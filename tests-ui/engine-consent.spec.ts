import {test,expect,type Page,type Route} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {parseAssessment} from '../lib/assessment';
import {runForensicIntelligence} from '../lib/forensic-intelligence';

/** A route handler that holds each request until release() is called. */
function hold(){
 const waiting:Route[]=[];let open=false;
 return {
  handler:async(route:Route)=>{if(open)return route.fulfill({status:503,contentType:'application/json',body:'{"error":"unreachable"}'});waiting.push(route);},
  release:async()=>{open=true;for(const r of waiting.splice(0))await r.fulfill({status:503,contentType:"application/json",body:"{\"error\":\"unreachable\"}"}).catch(()=>{/* request already aborted */});},
  count:()=>waiting.length
 };
}
async function saveSample(page:Page){
 await page.goto('/workbench');
 await page.getByRole('button',{name:'Try sample data'}).click();
 await page.getByRole('button',{name:'Save locally'}).click();
 await expect(page.getByRole('status')).toContainText(/saved locally/i);
}
/** Engine calls made by the page under test. A debounced request still leaving the previous page
 *  (e.g. /workbench during navigation) is excluded by its referrer, so it cannot be miscounted. */
function engineCalls(page:Page,from:RegExp){
 const calls:string[]=[];
 page.on('request',r=>{const p=new URL(r.url()).pathname;
  if(p.startsWith('/api/engine/intelligence/')&&from.test(r.headers()['referer']||''))calls.push(p);});
 return calls;
}

test('saved assessments stay in the browser on /intelligence until the user opts in to the private engine',async({page})=>{
 await saveSample(page);
 const calls=engineCalls(page,/\/intelligence/);
 await page.goto('/intelligence');
 await expect(page.locator('.fi-portfolio-table tbody tr')).toHaveCount(1);
 await expect(page.locator('.fi-hub-source')).toContainText(/nothing is transmitted unless you choose/i);
 await expect(page.locator('.fi-report .cq-engine-provenance')).toHaveAttribute('data-engine-source','browser');
 await expect(page.locator('.fi-report .cq-engine-provenance')).toContainText('not sent to the private engine');
 await page.waitForTimeout(900);
 expect(calls).toEqual([]);
 await page.getByRole('button',{name:/Analyse on CREQOR’s private engine/}).click();
 await expect(page.getByRole('button',{name:/Analyse in this browser only/})).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('.fi-hub-source')).toContainText(/does not store them/i);
 await expect.poll(()=>calls.slice().sort()).toEqual(expect.arrayContaining(['/api/engine/intelligence/forensic','/api/engine/intelligence/portfolio']));
 // The choice is not persisted: a reload is local again.
 await page.reload();
 await expect(page.getByRole('button',{name:/Analyse on CREQOR’s private engine/})).toHaveAttribute('aria-pressed','false');
});

test('research desk analyses locally by default and waits for current results before exporting the index',async({page})=>{
 await saveSample(page);
 const calls=engineCalls(page,/\/desk/);
 const portfolio=hold();
 await page.route('**/api/engine/intelligence/portfolio',portfolio.handler);
 await page.goto('/desk');
 await expect(page.locator('.rd-entry')).toHaveCount(1);
 await expect(page.locator('.rd-stats')).toContainText('Stored and analysed only in this browser');
 await expect(page.locator('.rd-entry-value strong')).not.toHaveText('Calculating…');
 const exportCsv=page.getByRole('button',{name:'Export CSV'});
 await expect(exportCsv).toBeEnabled();
 await page.waitForTimeout(900);
 expect(calls).toEqual([]);
 await page.getByRole('button',{name:/Analyse on CREQOR’s private engine/}).click();
 await expect.poll(portfolio.count).toBe(1);
 // While the engine result is outstanding the retained value is not current: export is blocked with a hint.
 await expect(exportCsv).toBeDisabled();
 await expect(page.locator('.rd-index-actions .cq-recalc-hint')).toHaveText('Recalculating…');
 await portfolio.release();
 await expect(exportCsv).toBeEnabled();
 await expect(page.locator('.rd-index-head .cq-engine-provenance')).toContainText('Computed in your browser — private engine unreachable');
 const download=page.waitForEvent('download');
 await exportCsv.click();
 const csv=await readFile(await (await download).path(),'utf8');
 expect(csv).toMatch(/synthetic/i);
});

test('workbench export, print and scenario application wait until the result matches the inputs',async({page})=>{
 const assessment=hold();
 await page.route('**/api/engine/intelligence/assessment',assessment.handler);
 await page.goto('/workbench');
 await page.getByRole('button',{name:'Try sample data'}).click();
 const toolbar=page.locator('.wk-toolbar-end');
 await expect(toolbar.getByRole('button',{name:'Export CSV'})).toBeDisabled();
 await expect(toolbar.getByRole('button',{name:'Print / PDF'})).toBeDisabled();
 await expect(toolbar.locator('.cq-recalc-hint')).toHaveText('Recalculating…');
 await page.getByRole('tab',{name:/03 Analysis/}).click();
 await expect(page.locator('.ic-scenario-bear').getByRole('button',{name:/Apply to draft/})).toBeDisabled();
 await assessment.release();
 await expect(toolbar.getByRole('button',{name:'Export CSV'})).toBeEnabled();
 await expect(toolbar.getByRole('button',{name:'Print / PDF'})).toBeEnabled();
 await expect(toolbar.locator('.cq-recalc-hint')).toHaveText('');
 await expect(page.locator('.ic-scenario-bear').getByRole('button',{name:/Apply to draft/})).toBeEnabled();
});

test('forensic JSON export records the provenance of the exported value',async({page})=>{
 await page.route('**/api/engine/intelligence/forensic',async route=>{
  const body=route.request().postDataJSON();
  const report=runForensicIntelligence(parseAssessment(body.assessment),body.asOf);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({computedBy:'creqor-dgx-engine',methodology:'creqor-forensic-v1',report})});
 });
 await page.route('**/api/engine/intelligence/portfolio',r=>r.fulfill({status:503,contentType:'application/json',body:'{}'}));
 await page.goto('/intelligence');
 await page.getByRole('button',{name:/Try synthetic example/i}).click();
 const region=page.getByRole('region',{name:'CREQOR forensic intelligence review'});
 await expect(region.locator('.cq-engine-provenance')).toHaveAttribute('data-engine-source','browser');
 const exportJson=async()=>{const d=page.waitForEvent('download');await region.getByRole('button',{name:/Export JSON/}).click();return JSON.parse(await readFile(await (await d).path(),'utf8'));};
 const local=await exportJson();
 expect(local.computedBy).toBe('browser');
 expect(local.inputsCurrent).toBe(true);
 await page.getByRole('button',{name:/Analyse on CREQOR’s private engine/}).click();
 await expect(region.locator('.cq-engine-provenance')).toHaveAttribute('data-engine-source','engine');
 const remote=await exportJson();
 expect(remote.computedBy).toBe('creqor-dgx-engine');
 expect(remote.methodology).toBe('creqor-forensic-v1');
 expect(remote.inputsCurrent).toBe(true);
});
