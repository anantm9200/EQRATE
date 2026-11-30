'use client';
import type {EngineSource} from '@/lib/use-engine';

/** Always rendered (fixed footprint) so switching between engine, pending and browser states never shifts layout. */
export default function EngineProvenance({view,className}:{view:{source:EngineSource;label:string};className?:string}){
 return <span className={'cq-engine-provenance is-'+view.source+(className?' '+className:'')} data-engine-source={view.source} aria-live="polite">
  <span className="cq-engine-dot" aria-hidden="true"/>{view.label}
 </span>;
}

/**
 * Explicit, per-session opt-in before saved browser records are sent to CREQOR's private engine.
 * The choice lives in component state only — it is never persisted.
 */
export function EngineConsent({enabled,onChange,className}:{enabled:boolean;onChange:(next:boolean)=>void;className?:string}){
 return <div className={'cq-engine-consent'+(className?' '+className:'')} data-engine-consent={enabled?'granted':'local'}>
  <button type="button" className="wk-button wk-outline" aria-pressed={enabled} onClick={()=>onChange(!enabled)}>{enabled?'Analyse in this browser only':'Analyse on CREQOR’s private engine'}</button>
  <small>{enabled
   ?'For this session, company details, financial inputs, ratings, source references and analyst notes are sent to CREQOR’s private engine to compute results. The engine does not store them.'
   :'Analysed in this browser — nothing is sent. Opting in sends company details, financial inputs, ratings, source references and analyst notes to CREQOR’s private engine for this session only; the engine does not store them.'}</small>
 </div>;
}

/** Fixed-footprint hint shown while actions are disabled because the displayed result does not yet match the inputs. */
export function RecalcHint({current,text='Recalculating…'}:{current:boolean;text?:string}){
 return <span className={'cq-recalc-hint'+(current?' is-current':'')} aria-live="polite" data-recalculating={current?undefined:"true"}>{current?'':text}</span>;
}
