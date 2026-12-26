import test from 'node:test';
import assert from 'node:assert/strict';
import {saveVideo} from '../save.mjs';

const video = {currentSrc:'https://example.org/movie', getClientRects:()=>[{}]};
let videos, calls, clicked, response;
globalThis.location = new URL('https://example.org/watch');
globalThis.document = {
  querySelectorAll:()=>videos,
  createElement:()=>({click(){clicked=this.download;URL.revokeObjectURL(this.href);}})
};
globalThis.fetch = async (url,options)=>{calls.push({url,options});return response;};
const timeout = globalThis.setTimeout;
globalThis.setTimeout = (...args)=>timeout(...args).unref();
test.beforeEach(()=>{
  videos=[video];calls=[];clicked=null;
  response=new Response('sample',{headers:{'Content-Type':'video/mp4'}});
});
test('save one playing file using browser-managed same-origin credentials',async()=>{
  videos.push({...video,paused:true});
  await saveVideo();
  assert.match(clicked,/\.mp4$/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,video.currentSrc);
  assert.equal(calls[0].options.credentials,'same-origin');
  assert.equal(calls[0].options.redirect,'error');
});
test('skip ambiguous, restricted and streaming players',async()=>{
  for(const list of [[],[video,video],[{...video,mediaKeys:{}}],[{...video,controlsList:{contains:()=>true}}],[{...video,currentSrc:'https://example.org/a.m3u8'}]]){
    videos=list;await saveVideo();
  }
  assert.equal(calls.length,0);
});
test('reject login HTML, denied, partial, empty and oversized responses',async()=>{
  for(response of [new Response('<html>'),new Response('',{status:403}),new Response('part',{status:206,headers:{'content-type':'video/mp4'}}),new Response('',{headers:{'content-type':'video/mp4'}}),new Response('large',{headers:{'content-type':'video/mp4','content-length':'400000000'}})]){
    await saveVideo();assert.equal(clicked,null);
  }
});
