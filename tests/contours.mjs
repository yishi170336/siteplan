import assert from 'node:assert/strict'
import {contours} from '../src/contours.ts'
const samples=Array.from({length:81},(_,k)=>[k%9,Math.floor(k/9)]);
const extract=(values,margins)=>contours(samples,[1,1],values,margins);
const all=samples.map(()=>true);
assert.equal(extract(all).length,1);
assert.equal(extract(all.map(()=>false)).length,0);
const inside=samples.map(([x,y])=>x===4 && y===4);
assert.equal(extract(inside).length,1);
assert.equal(extract(inside.map(v=>!v)).length,2);
assert.equal(extract(samples.map(([x,y])=>y===3&&(x===2||x===6))).length,2);
const line=extract(inside,inside.map(v=>v?1:-3))[0];
assert(line.some(p=>p[0]===4.25 && p[1]===4));
assert(extract(all).flat().every(p=>p.every(Number.isFinite)));
console.log('Contour topology and margin tests passed');
