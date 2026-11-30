import test from 'node:test';
import assert from 'node:assert/strict';
import {NextRequest} from 'next/server';
import {proxyIntelligence,readBodyWithin,INTELLIGENCE_BODY_LIMIT} from '../lib/engine-proxy';

const tooLarge={error:'Request too large for the engine (250 KB maximum).'};
/** A request whose body stream records how many chunks were pulled. */
function streamed(chunks:number,chunkSize:number,headers:Record<string,string>={}){
 let pulled=0;
 const body=new ReadableStream<Uint8Array>({pull(c){if(pulled>=chunks){c.close();return;}pulled++;c.enqueue(new Uint8Array(chunkSize).fill(32));}});
 const req=new NextRequest('https://creqor.example/api/x',{method:'POST',body,headers,duplex:'half'} as ConstructorParameters<typeof NextRequest>[1]);
 return {req,pulled:()=>pulled};
}

test('a declared Content-Length over the limit is refused before the body is read',async()=>{
 const s=streamed(10,100_000,{'content-length':String(INTELLIGENCE_BODY_LIMIT+1)});
 assert.equal(await readBodyWithin(s.req,INTELLIGENCE_BODY_LIMIT),null);
 assert.equal(s.req.bodyUsed,false,'the body stream was never read');
});
test('an undeclared oversized stream is cancelled once it exceeds the limit',async()=>{
 const s=streamed(1000,50_000);
 assert.equal(await readBodyWithin(s.req,INTELLIGENCE_BODY_LIMIT),null);
 assert.ok(s.pulled()<=7,'stopped reading after ~limit bytes, pulled '+s.pulled());
});
test('a body within the limit is returned as text',async()=>{
 const req=new NextRequest('https://creqor.example/api/x',{method:'POST',body:JSON.stringify({a:'é'})});
 assert.equal(await readBodyWithin(req,INTELLIGENCE_BODY_LIMIT),'{"a":"é"}');
});
test('the proxy keeps its 413 and 400 responses',async()=>{
 const big=streamed(1000,50_000);
 const r=await proxyIntelligence(big.req,'/v1/valuation/dcf','test-413-'+Math.random());
 assert.equal(r.status,413);
 assert.deepEqual(await r.json(),tooLarge);
 assert.equal(r.headers.get('cache-control'),'no-store');
 const declared=await proxyIntelligence(new NextRequest('https://creqor.example/api/x',{method:'POST',body:'{}',
  headers:{'content-length':'999999'}}),'/v1/valuation/dcf','test-413b-'+Math.random());
 assert.equal(declared.status,413);
 const bad=await proxyIntelligence(new NextRequest('https://creqor.example/api/x',{method:'POST',body:'{not json'}),'/v1/valuation/dcf','test-400-'+Math.random());
 assert.equal(bad.status,400);
 assert.deepEqual(await bad.json(),{error:'Invalid JSON.'});
});
