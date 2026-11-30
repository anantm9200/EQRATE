/**
 * Identity routes of the private DGX engine: the global directory, featured entities and
 * the latest GLEIF Golden Copy publication, all served from the imported Golden Copy in
 * cq_lei_catalogue. No live GLEIF calls are made here (the DGX cannot reach api.gleif.org).
 */
import type {Pool} from 'pg';
import type {LeiEntity} from '../../lib/gleif';
import {FEATURED_ENTITY_NAMES,FEATURED_UNIVERSE_LIMIT,selectFeaturedEntity,type CompanyUniverseRecord} from '../../lib/company-universe';

export const DIRECTORY_PAGE_SIZE=60;
/** Bounded offset pagination: page × 60 never exceeds 12,000 rows per filter. */
export const DIRECTORY_MAX_PAGE=200;
/** Filtered totals are counted exactly up to this bound, then reported as a lower bound. */
export const DIRECTORY_COUNT_CAP=250000;

export type GoldenCopyPublication={runId:number;publishDate:string|null;officialRecords:number|null;
 rowsRead:number;importedAt:string|null;archiveSha256:string|null};

/** Latest complete, unlimited Golden Copy import (the publication the index reflects). */
export async function goldenCopyPublication(db:Pool):Promise<GoldenCopyPublication|null>{
 const r=await db.query<{id:string;source_publish_date:string|null;source_reported_records:string|null;rows_read:string;
  finished_at:Date|null;archive_sha256:string|null}>(
  `SELECT id::text,source_publish_date,source_reported_records::text,rows_read::text,finished_at,archive_sha256
   FROM public.cq_bulk_source_runs WHERE source='GLEIF_GOLDEN_COPY' AND status='complete' AND row_limit IS NULL
   ORDER BY id DESC LIMIT 1`);
 const x=r.rows[0];
 if(!x)return null;
 return {runId:Number(x.id),publishDate:x.source_publish_date,
  officialRecords:x.source_reported_records===null?null:Number(x.source_reported_records),
  rowsRead:Number(x.rows_read),importedAt:x.finished_at?.toISOString()||null,archiveSha256:x.archive_sha256?.trim()||null};
}

export type DirectoryFilters={q:string;country:string;page:number};
export function parseDirectoryFilters(sp:URLSearchParams):DirectoryFilters{
 const q=(sp.get('q')||'').trim();
 const country=(sp.get('country')||'').trim().toUpperCase();
 const rawPage=sp.get('page')||'1';
 if(!/^\d{1,3}$/.test(rawPage))throw new Error('BAD_DIRECTORY_PAGE');
 const page=Number(rawPage);
 if(page<1||page>DIRECTORY_MAX_PAGE)throw new Error('BAD_DIRECTORY_PAGE');
 if(q.length>90||(q.length>0&&q.length<2))throw new Error('BAD_DIRECTORY_QUERY');
 if(country&&!/^[A-Z]{2}$/.test(country))throw new Error('BAD_DIRECTORY_COUNTRY');
 return {q,country,page};
}

/** One page of the global directory: ISSUED registrations first, then legal name. */
export async function directoryPage(db:Pool,f:DirectoryFilters){
 const where:string[]=[],params:(string|number)[]=[];
 if(f.q){params.push(f.q.toLowerCase().replace(/[\\%_]/g,'\\$&')+'%');where.push('lower(legal_name) LIKE $'+params.length);}
 if(f.country){params.push(f.country);where.push('country_code = $'+params.length);}
 const filter=where.length?'WHERE '+where.join(' AND '):'';
 const offset=(f.page-1)*DIRECTORY_PAGE_SIZE;
 const [rows,publication,total]=await Promise.all([
  db.query<{source_payload:LeiEntity}>(
   `SELECT source_payload FROM public.cq_lei_catalogue ${filter}
    ORDER BY (registration_status<>'ISSUED'),lower(legal_name),lei
    LIMIT $${params.length+1} OFFSET $${params.length+2}`,[...params,DIRECTORY_PAGE_SIZE+1,offset]),
  goldenCopyPublication(db),
  directoryTotal(db,filter,params)
 ]);
 // One extra row is read so "more" is proven by the data, never inferred from a maintained
 // count that can lag behind an import in progress.
 const extra=rows.rows.length>DIRECTORY_PAGE_SIZE;
 const results=rows.rows.slice(0,DIRECTORY_PAGE_SIZE).map(r=>r.source_payload);
 // A displayed total smaller than the rows already seen is stale: report at least what exists.
 const totalN=Math.max(total.n,offset+rows.rows.length);
 return {results,total:totalN,totalIsLowerBound:total.lowerBound,page:f.page,pageSize:DIRECTORY_PAGE_SIZE,
  hasMore:extra&&f.page<DIRECTORY_MAX_PAGE,
  maxPage:DIRECTORY_MAX_PAGE,published:publication?.publishDate||'',source:'GLEIF' as const,origin:'private-index' as const,
  notice:'From the GLEIF Golden Copy imported to CREQOR’s private index. LEI coverage is not universal; this list does not establish share listing, sector, audited financials, market prices or ratings.'};
}
async function directoryTotal(db:Pool,filter:string,params:(string|number)[]):Promise<{n:number;lowerBound:boolean}>{
 if(!filter){
  // Unfiltered: the maintained exact count (cq_stat_counts), never a per-request full scan.
  const kept=await db.query<{value:string|null}>(`SELECT value::text FROM public.cq_stat_counts WHERE name='leiEntities'`);
  if(kept.rows[0]?.value!=null)return {n:Number(kept.rows[0].value),lowerBound:false};
 }
 const r=await db.query<{n:string}>(`SELECT count(*)::text n FROM (SELECT 1 FROM public.cq_lei_catalogue ${filter} LIMIT ${DIRECTORY_COUNT_CAP+1}) s`,params);
 const n=Number(r.rows[0]?.n||0);
 return n>DIRECTORY_COUNT_CAP?{n:DIRECTORY_COUNT_CAP,lowerBound:true}:{n,lowerBound:false};
}

/** Index-friendly LIKE prefix for a featured name: lower-case text up to the first punctuation. */
export function featuredPrefix(name:string):string{
 const lower=name.toLowerCase();
 const cut=lower.search(/[^a-z0-9 ]/);
 return (cut===-1?lower:lower.slice(0,cut)).trimEnd().replace(/[\\%_]/g,'\\$&')+'%';
}
const toCard=(e:LeiEntity):CompanyUniverseRecord=>({lei:e.lei,name:e.name,country:e.country,jurisdiction:e.jurisdiction,
 registrationStatus:e.registrationStatus,status:e.status,sourceUrl:e.sourceUrl,lastUpdate:e.lastUpdate});

/** Featured names resolved by normalized exact legal name (ISSUED preferred), then filled
 *  with ISSUED Indian entities (listed CIN first) from the same index. Nothing is generated. */
export async function featuredEntities(db:Pool){
 const prefixes=FEATURED_ENTITY_NAMES.map(featuredPrefix);
 // One query per name: a LIKE pattern bound as a plain parameter is planned with its value and
 // uses the text_pattern_ops index; a pattern taken from unnest() forces a full scan per name.
 const candidates={rows:[] as {k:number;source_payload:LeiEntity}[]};
 for(const [i,prefix] of prefixes.entries()){
  const r=await db.query<{source_payload:LeiEntity}>(`SELECT source_payload FROM public.cq_lei_catalogue
   WHERE lower(legal_name) LIKE $1 ORDER BY (registration_status<>'ISSUED'),lower(legal_name),lei LIMIT 40`,[prefix]);
  for(const row of r.rows)candidates.rows.push({k:i+1,source_payload:row.source_payload});
 }
 const seen=new Set<string>(),records:CompanyUniverseRecord[]=[];
 FEATURED_ENTITY_NAMES.forEach((name,i)=>{
  const pick=selectFeaturedEntity(name,candidates.rows.filter(r=>r.k===i+1).map(r=>r.source_payload));
  if(pick&&!seen.has(pick.lei)){seen.add(pick.lei);records.push(toCard(pick));}
 });
 const resolved=records.length;
 // Fill with ISSUED, ACTIVE Indian entities: listed CINs first, then the rest. Each step reads a
 // bounded slice of the small India view by name, never sorting the whole catalogue (a single
 // ordered query over all of it took >10 s and hit the engine's statement timeout).
 for(const listed of [true,false]){
  if(records.length>=FEATURED_UNIVERSE_LIMIT)break;
  const fill=await db.query<{source_payload:LeiEntity}>(
   `SELECT c.source_payload FROM (
     SELECT i.lei FROM public.cq_india_entities i
     WHERE i.registration_status='ISSUED' AND ${listed?"i.cin_listing='L'":"i.cin_listing IS DISTINCT FROM 'L'"} AND NOT (i.lei = ANY($1::text[]))
      -- Eligibility is decided before LIMIT, so inactive rows never consume a slot. The probe is
      -- a primary-key lookup per candidate read in name order, still bounded by the LIMIT.
      AND EXISTS (SELECT 1 FROM public.cq_lei_catalogue a WHERE a.lei=i.lei AND a.entity_status='ACTIVE')
     ORDER BY lower(i.legal_name),i.lei LIMIT $2) x
    JOIN public.cq_lei_catalogue c ON c.lei=x.lei AND c.entity_status='ACTIVE'
    ORDER BY lower(c.legal_name),c.lei`,[[...seen],FEATURED_UNIVERSE_LIMIT-records.length]);
  for(const r of fill.rows)if(!seen.has(r.source_payload.lei)){seen.add(r.source_payload.lei);records.push(toCard(r.source_payload));}
 }
 return {records:records.slice(0,FEATURED_UNIVERSE_LIMIT),attempted:FEATURED_ENTITY_NAMES.length,resolved,origin:'private-index' as const};
}
