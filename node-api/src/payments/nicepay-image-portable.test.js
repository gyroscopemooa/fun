import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import express from 'express';
import { CreditStore } from '../credits/store.js';
import { NicepayOrderStore } from './nicepay-orders.js';
import { createNicepayStagingRouter } from './nicepay-callback.js';
import { createNicepayImageRuntime, createNicepayImageRightsPolicy } from './nicepay-image-staging.js';

test('image order reaches owned delivery exactly once after a verified card callback', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nice-image-portable-'));
  const database = path.join(dir, 'wallet.sqlite');
  const creditStore = new CreditStore(database);
  const store = new NicepayOrderStore(database);
  const image = Buffer.from('synthetic image bytes');
  const artifacts = new Map([['source', { owner:'buyer', kind:'source', buffer:image }]]);
  const resolve = ({ artifactId, owner, kind, orderId }) => {
    const a = artifacts.get(artifactId);
    if (!a || a.owner !== owner || a.kind !== kind || (orderId && a.orderId !== orderId)) throw Error('Owned artifact required');
    return a;
  };
  const storage = {
    resolve,
    assertActive(artifactId) { assert.ok(artifacts.has(artifactId)); },
    read(query) { return resolve(query).buffer; },
    async prepareGeneration() { return { dir, outputIds:['output'], release:async()=>{} }; },
    async put(artifact) {
      artifacts.set(artifact.reservationId, artifact);
      return { artifactId:artifact.reservationId };
    }
  };
  let providerCalls = 0, approvals = 0;
  const runtime = createNicepayImageRuntime({
    enabled:true, creditStore, storage,
    resolveCheckoutRights:createNicepayImageRightsPolicy({ figure:{tool:'ai_image',mode:'figure',provider:'openai'} }),
    provider:async ({outputDir,mode,provider,imageBuffer}) => {
      providerCalls++;
      assert.deepEqual(imageBuffer,image);
      const filePath=path.join(outputDir,'synthetic-result.png');
      await fs.writeFile(filePath,image);
      return {filePath,mode,provider};
    }
  });
  const origin='https://manytool.net';
  const config={variant:'legacy',id:'testmid001',secret:'offline-only-fixture',returnUrl:origin+'/payment/return'};
  const app=express();
  app.use('/payment', createNicepayStagingRouter({
    enabled:true, store, creditStore, config, origin, toolAdapters:runtime.adapters,
    policy:{enabled:true,apiConfirmed:true,variant:'legacy',categories:{direct:{approved:true,methods:['card'],maxAmountKrw:9900}}},
    catalog:{base:{category:'direct',amount:9900,currency:'KRW',recurring:false,goodsName:'AI Image'}},
    authenticate:req=>req.headers['x-owner'],
    client:{approve:async (auth,order)=>{ approvals++; return {verified:true,orderId:order.id,tid:auth.TxTid,amount:order.amount,currency:'KRW'}; }}
  }));
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise(resolve=>server.once('listening',resolve));
    const url='http://127.0.0.1:'+server.address().port+'/payment';
    const post=(route,body,owner='buyer')=>fetch(url+route,{method:'POST',headers:{Origin:origin,'x-owner':owner,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const checkout=await post('/checkout',{productId:'base',input:{photoId:'source',variant:'figure',userInput:'studio light'}});
    assert.equal(checkout.status,200,await checkout.clone().text());
    const form=await checkout.text();
    assert.match(form,/name="Amt" value="9900"/);
    const orderId=/name="Moid" value="([^"]+)"/.exec(form)[1];
    const execute={orderId,input:{photoId:'source'}};
    assert.equal((await post('/execute',execute)).status,409);
    const auth={AuthResultCode:'0000',MID:config.id,Moid:orderId,Amt:'9900',AuthToken:'fixture',TxTid:'b'.repeat(30),PayMethod:'CARD',NextAppURL:'https://dc1-api.nicepay.co.kr/webapi/pay_process.jsp'};
    const callback=amount=>{
      const fields={...auth,Amt:amount,Signature:createHash('sha256').update(auth.AuthToken+config.id+amount+config.secret).digest('hex')};
      return fetch(url+'/return',{method:'POST',body:new URLSearchParams(fields)});
    };
    assert.notEqual((await callback('1')).status,200);
    assert.equal(approvals,0);
    assert.equal((await callback('9900')).status,200);
    await callback('9900');
    assert.equal(approvals,1);
    assert.notEqual((await post('/execute',execute,'other')).status,200);
    const delivered=await post('/execute',execute);
    assert.equal(delivered.status,200,await delivered.clone().text());
    const {result}=await delivered.json();
    const candidateId=result.candidates[0].id;
    assert.deepEqual(await runtime.download({orderId,owner:'buyer',candidateId}),image);
    await assert.rejects(runtime.download({orderId,owner:'other',candidateId}));
    await post('/execute',execute);
    assert.equal(providerCalls,1);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    store.close();
    creditStore.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
});
