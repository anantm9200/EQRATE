'use client';
import {useEffect,useRef,useState} from 'react';
import {computeAssessment,type Assessment,type AssessmentResult} from '@/lib/assessment';
import {reviewAssessment,buildSensitivity,buildScenarios,type Readiness,type SensitivityTable,type Scenario} from '@/lib/research-intelligence';
import {runForensicIntelligence,type IntelligenceReport} from '@/lib/forensic-intelligence';
import {analyzePortfolio,type PortfolioIntelligence} from '@/lib/portfolio-intelligence';
import {portfolioSummary,type PortfolioSummary} from '@/lib/intelligence-summary';
import {calculateDcf,type DcfInput,type DcfResult} from '@/lib/valuation';

/**
 * Intelligence is computed by CREQOR's private DGX engine (through /api/engine/*).
 * The engine result is authoritative. While a new result is on its way the previous one
 * stays on screen (with `current:false`); if the engine cannot be reached the same calculation
 * runs in the browser and is labelled as such, so the tools keep working and the label stays honest.
 * In 'local' mode nothing is transmitted at all.
 */
export type EngineSource='engine'|'browser'|'pending';
/** Where the value on screen was actually computed, regardless of whether a newer calculation is pending. */
export type EngineOrigin='engine'|'browser';
export type EngineView<T>={
 value:T;source:EngineSource;label:string;methodology:string|null;
 /** True only when `value` was produced for exactly the current inputs and no newer calculation is pending. */
 current:boolean;
 /** Provenance of `value` itself — use this (not `source`) when exporting or attributing the shown value. */
 origin:EngineOrigin;
 /** Human-readable provenance of `value` itself (unlike `label`, which describes the current state). */
 valueLabel:string;
};
const INITIAL_LOCAL_LABEL='Computed in your browser — private engine result pending';
/** 'engine' sends the inputs to CREQOR's private engine; 'local' keeps them in the browser. */
export type EngineMode='engine'|'local';
export const ENGINE_DEBOUNCE_MS=300;
export const ENGINE_PENDING_LABEL='Calculating on the CREQOR private engine…';
export const LOCAL_PENDING_LABEL='Calculating in your browser…';
export const BROWSER_FALLBACK_LABEL='Computed in your browser — private engine unreachable';
export const LOCAL_ONLY_LABEL='Computed in your browser — not sent to the private engine';
export function engineLabel(methodology:string){return 'Computed by the CREQOR private engine · '+methodology;}
type EngineReply={computedBy?:unknown;methodology?:unknown};
type Settled<T>={valueKey:string;mode:EngineMode;value:T;origin:EngineOrigin;label:string;methodology:string|null;settled:boolean};

export function useEngine<R extends EngineReply,T,B extends object=object>(path:string,body:B,local:()=>T,select:(reply:R,requestBody:B)=>T,mode:EngineMode='engine'):EngineView<T>{
 const key=JSON.stringify(body);
 const localRef=useRef(local);
 const selectRef=useRef(select);
 // Refreshed after commit (declared before the request effect, so it runs first): a render React
 // discards can never leak its callbacks into a pending request.
 useEffect(()=>{localRef.current=local;selectRef.current=select;});
 const [state,setState]=useState<Settled<T>>(()=>({valueKey:key,mode,value:local(),origin:'browser',label:mode==='local'?LOCAL_ONLY_LABEL:INITIAL_LOCAL_LABEL,methodology:null,settled:false}));
 useEffect(()=>{
  if(mode==='local'){
   setState({valueKey:key,mode,value:localRef.current(),origin:'browser',label:LOCAL_ONLY_LABEL,methodology:null,settled:true});
   return;
  }
  const controller=new AbortController();
  const timer=window.setTimeout(async()=>{
   let reason='private engine unreachable';
   try{
    const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:key,signal:controller.signal,cache:'no-store'});
    if(res.ok){
     const data=await res.json() as R;
     if(data&&data.computedBy==='creqor-dgx-engine'&&typeof data.methodology==='string'){
      const value=selectRef.current(data,JSON.parse(key) as B);
      if(!controller.signal.aborted)setState({valueKey:key,mode,value,origin:'engine',label:engineLabel(data.methodology),methodology:data.methodology,settled:true});
      return;
     }
    }else if(res.status===429)reason='engine rate limit reached';
    else if(res.status===413)reason='input too large for the private engine';
    else if(res.status===400)reason='private engine rejected the input';
   }catch{/* network failure or malformed reply: fall back below */}
   if(controller.signal.aborted)return;
   setState({valueKey:key,mode,value:localRef.current(),origin:'browser',label:'Computed in your browser — '+reason,methodology:null,settled:true});
  },ENGINE_DEBOUNCE_MS);
  return ()=>{window.clearTimeout(timer);controller.abort();};
 },[path,key,mode]);
 // Derived during render: the retained value stays visible but is never reported as current for new inputs.
 const current=state.settled&&state.valueKey===key&&state.mode===mode;
 return {value:state.value,origin:state.origin,current,methodology:state.methodology,valueLabel:state.label,
  source:current?state.origin:'pending',label:current?state.label:mode==='local'?LOCAL_PENDING_LABEL:ENGINE_PENDING_LABEL};
}

const today=()=>new Date().toISOString().slice(0,10);
const assessmentKeys=['id','name','identifier','country','industry','kind','currency','asOf','fields','active','weights','evidence','ratings','analystNotes','updatedAt'] as const;
/** Exactly the assessment fields the engine validates (JSON turns a cleared NaN weight into null, which the engine accepts). */
export function assessmentWire(a:Assessment){
 return Object.fromEntries(assessmentKeys.map(k=>[k,a[k]]));
}

export type AssessmentIntelligence={result:AssessmentResult;review:Readiness;sensitivity:SensitivityTable;scenarios:Scenario[]};
export type AssessmentOptions={discountStep:number;terminalStep:number;growthShift:number;discountShift:number};
const defaultOptions:AssessmentOptions={discountStep:1,terminalStep:.5,growthShift:2,discountShift:2};
export function useAssessmentIntelligence(a:Assessment,o:AssessmentOptions=defaultOptions){
 const asOf=today();
 return useEngine<EngineReply&AssessmentIntelligence,AssessmentIntelligence>('/api/engine/intelligence/assessment',
  {assessment:assessmentWire(a),asOf,sensitivity:{discountStep:o.discountStep,terminalStep:o.terminalStep},scenarios:{growthShift:o.growthShift,discountShift:o.discountShift}},
  ()=>({result:computeAssessment(a),review:reviewAssessment(a,asOf),sensitivity:buildSensitivity(a,o.discountStep,o.terminalStep),scenarios:buildScenarios(a,o.growthShift,o.discountShift)}),
  r=>({result:r.result,review:r.review,sensitivity:r.sensitivity,scenarios:r.scenarios}));
}
export function useForensicReport(a:Assessment,mode:EngineMode='engine'){
 const asOf=today();
 return useEngine<EngineReply&{report:IntelligenceReport},IntelligenceReport>('/api/engine/intelligence/forensic',
  {assessment:assessmentWire(a),asOf},()=>runForensicIntelligence(a,asOf),r=>r.report,mode);
}
/** `inputKeys[id]` is the content key of the record each summary was computed from. */
export type PortfolioView={portfolio:PortfolioIntelligence;summaries:PortfolioSummary[];inputKeys:Record<string,string>};
type PortfolioBody={assessments:Record<string,unknown>[];asOf:string};
function keysOf(records:readonly Record<string,unknown>[]){
 return Object.fromEntries(records.map(r=>[String(r.id),JSON.stringify(r)]));
}
export function usePortfolioIntelligence(list:readonly Assessment[],mode:EngineMode='engine'){
 const asOf=today();
 const wire=list.slice(0,30).map(assessmentWire);
 return useEngine<EngineReply&{portfolio:PortfolioIntelligence;summaries:PortfolioSummary[]},PortfolioView,PortfolioBody>('/api/engine/intelligence/portfolio',
  {assessments:wire,asOf},
  ()=>({portfolio:analyzePortfolio(list.slice(0,30)),summaries:list.slice(0,30).map(a=>portfolioSummary(a,asOf)),inputKeys:keysOf(wire)}),
  (r,body)=>({portfolio:r.portfolio,summaries:r.summaries,inputKeys:keysOf(body.assessments)}),mode);
}
/** The summary for `a` only if it was computed from exactly this version of the record; otherwise undefined. */
export function summaryFor(view:PortfolioView,summaries:ReadonlyMap<string,PortfolioSummary>,a:Assessment):PortfolioSummary|undefined{
 const s=summaries.get(a.id);
 return s&&view.inputKeys[a.id]===JSON.stringify(assessmentWire(a))?s:undefined;
}
export type DcfOutcome={ok:true;result:DcfResult}|{ok:false;error:string};
export function useDcfCases(cases:DcfInput[]){
 return useEngine<EngineReply&{results:DcfOutcome[]},DcfOutcome[]>('/api/engine/valuation/dcf',{cases},
  ()=>cases.map(c=>{try{return {ok:true as const,result:calculateDcf(c)};}catch(e){return {ok:false as const,error:e instanceof Error?e.message:'Invalid inputs'};}}),
  r=>r.results);
}
