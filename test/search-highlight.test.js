import test from 'node:test'
import assert from 'node:assert/strict'
import { paintSearchHit } from '../web/search-highlight.js'

test('rendered placeholders and generated captions never steal occurrence indices from source text', t => {
  const previous = globalThis.NodeFilter
  globalThis.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }
  t.after(() => { if (previous === undefined) delete globalThis.NodeFilter; else globalThis.NodeFilter = previous })
  const block = {}
  const node = (data, className = '') => ({data, nodeType:3, parentElement:{closest(selector) {
    if (className && selector.split(',').map(x=>x.trim()).includes(className)) return {}
    if (selector.includes('.block')) return block
    return null
  }}})
  const nodes = [node('［公式］','.formula'), node('公式定义 '), node('Bloch generated caption','figcaption'), node('Bloch source BLOCH final'), node(' Across'), {nodeType:1,tagName:'BR'}, node('lines')]
  const ranged = []
  const rect = {left:0,top:0,width:100,height:100}
  const overlay = {replaceChildren(fragment) {this.firstElementChild=fragment?.children[0]??null}, getBoundingClientRect:()=>rect}
  const doc = {
    createTreeWalker(_,mask) {let i=-1; const visible=nodes.filter(n=>n.nodeType===3 || (mask&1)); return {nextNode(){this.currentNode=visible[++i];return !!this.currentNode}}},
    createDocumentFragment:()=>({children:[],append(mark){this.children.push(mark)}}),
    createElement:()=>({style:{},dataset:{}}),
    createRange:()=>({setStart(node,offset){ranged.push([node.data,offset])},setEnd(){},getClientRects:()=>[rect]}),
  }
  const root={ownerDocument:doc}
  assert.ok(paintSearchHit(root,overlay,{query:'公式',occurrence:0}))
  assert.deepEqual(ranged.shift(),['公式定义 ',0])
  assert.ok(paintSearchHit(root,overlay,{query:'bloch',occurrence:1}))
  assert.deepEqual(ranged.shift(),['Bloch source BLOCH final',13])
  assert.ok(paintSearchHit(root,overlay,{query:'across lines',occurrence:0}))
  assert.deepEqual(ranged,[[' Across',1],['lines',0]])
})
