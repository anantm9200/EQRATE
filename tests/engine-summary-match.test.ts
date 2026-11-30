import test from 'node:test';
import assert from 'node:assert/strict';
import {createAssessment} from '../lib/assessment';
import {analyzePortfolio} from '../lib/portfolio-intelligence';
import {portfolioSummary} from '../lib/intelligence-summary';
import {assessmentWire,summaryFor,type PortfolioView} from '../lib/use-engine';

function viewFor(list:ReturnType<typeof createAssessment>[]):PortfolioView{
 // Same shape the hook builds from the request body (JSON round-trip, as sent to the engine).
 const wire=JSON.parse(JSON.stringify(list.map(assessmentWire))) as Record<string,unknown>[];
 return {portfolio:analyzePortfolio(list),summaries:list.map(a=>portfolioSummary(a,'2026-11-30')),
  inputKeys:Object.fromEntries(wire.map(r=>[String(r.id),JSON.stringify(r)]))};
}

test('a summary is used only for the exact record version it was computed from',()=>{
 const a=createAssessment('2026-11-30');a.name='Alpha';a.fields.revenue=100;a.weights={...a.weights,dcf:Number.NaN};
 const view=viewFor([a]);
 const byId=new Map(view.summaries.map(s=>[s.id,s]));
 assert.ok(summaryFor(view,byId,a),'unchanged record (including a cleared NaN weight) matches');
 const replaced={...a,fields:{...a.fields,revenue:250}};
 assert.equal(summaryFor(view,byId,replaced),undefined,'same id with different inputs must not reuse the old summary');
 const other=createAssessment('2026-11-30');
 assert.equal(summaryFor(view,byId,other),undefined,'a record without a summary has none');
});
