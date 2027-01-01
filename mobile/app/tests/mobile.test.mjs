import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const read = file => readFileSync(new URL("../web/" + file, import.meta.url), "utf8");
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
const entries = [
  {id:"a", title:"Alpha", starred:false}, {id:"b", title:"Beta", starred:true}
].map(i => ({...i, kind:"login", search:i.title.toLowerCase(), folder:"", hasTotp:true}));
async function fixture(t, list = entries, hindi = false) {
  const win = new Window({url:"https://tauri.localhost", settings:{disableJavaScriptFileLoading:true, disableCSSFileLoading:true}});
  t.after(() => win.happyDOM.close());
  const html = read("index.html");
  win.document.body.innerHTML = html.split("<body>")[1].split("<script")[0];
  if (hindi) win.localStorage.setItem("hindi","1");
  let failed = true, locked = false;
  const calls = [];
  win.__TAURI__ = {core:{invoke:async (name,args) => {
    calls.push(name);
    switch(name) {
      case "vault_status": return {unlocked:!locked,hasCopy:true, revision:1,summary:{refreshedMs:Date.now()}};
      case "vault_settings": return {settings:{lockOnBackground:true,clipboardS:30,theme:"system"},autofillOn:true};
      case "vault_items": return list;
      case "vault_detail": return {...list[0],fields:[{key:"password",secret:true,label:"Password"},{key:"url",value:"https://example.org",label:"Website"}]};
      case "vault_reveal": return "demo-value";
      case "vault_totp":
        if (args.id === "b" && failed) { failed=false; throw {code:"unavailable"}; }
        return {code:"123456",remaining:4,period:30};
      case "vault_health": return [2,0,1,0];
      case "vault_left": case "vault_lock": locked=true; break;
    }
  }}};
  const ctx = vm.createContext({window:win,document:win.document,history:win.history,navigator:win.navigator,
    localStorage:win.localStorage,crypto:win.crypto,URL,console,requestAnimationFrame:win.requestAnimationFrame,
    setInterval:win.setInterval,clearInterval:win.clearInterval,setTimeout:win.setTimeout,clearTimeout:win.clearTimeout});
  for (const [,file] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(file),ctx,{filename:file});
  await pause();
  const el = id => win.document.getElementById(id);
  assert.equal(el("list").hidden,false);
  return {win,el,calls,ctx};
}

test("one unavailable code leaves other codes usable, retry and copy now work", async t => {
  const {el,calls,ctx} = await fixture(t);
  await ctx.showTab("codes");
  await pause();
  const rows = el("codes").querySelectorAll(".code-row");
  assert.equal(rows[0].dataset.id,"b");
  assert.match(rows[0].textContent,/Retry/);
  assert.match(rows[1].textContent,/123 456/);
  rows[0].click();
  await pause();
  assert.match(rows[0].textContent,/123 456/);
  rows[0].click();
  await pause();
  assert.equal(el("confirm-now").hidden,false);
  el("confirm-now").click();
  assert.ok(calls.includes("vault_copy_totp"));
});

test("leaving clears revealed fields and requests lock", async t => {
  const {win,el,ctx,calls} = await fixture(t);
  await ctx.openEntry("a");
  assert.equal(el("website").hidden,false);
  el("fields").querySelector("[data-reveal]").click();
  await pause();
  assert.match(el("fields").textContent,/demo-value/);
  Object.defineProperty(win.document,"hidden",{value:true});
  win.document.dispatchEvent(new win.Event("visibilitychange"));
  assert.equal(el("fields").textContent,"");
  assert.ok(calls.includes("vault_left"));
});

test("generator, health and lock cleanup", async t => {
  const {el,ctx} = await fixture(t);
  await ctx.openSettings();
  el("generate").click();
  assert.match(el("generated").textContent,/^[\w-]{24}$/);
  el("check-health").click();
  await pause();
  assert.equal(el("health").children.length,4);
  ctx.forget();
  assert.equal(el("generated").textContent,"");
  assert.equal(el("health").textContent,"");
});

test("Hindi labels leave account titles untouched",async t => {
  const {el} = await fixture(t,entries,true);
  assert.equal(el("list-title").textContent,"वॉल्ट");
  assert.match(el("items").textContent,/Beta/);
});

test("large vault search benchmark",async t => {
  const list = Array.from({length:5000},(_,i)=>({id:String(i),kind:"login",title:"Example "+i,search:"example "+i,folder:"Work"}));
  const {win,el,ctx} = await fixture(t,list);
  let renders = 0;
  const draw = ctx.drawItems;
  ctx.drawItems = (...args) => { renders++; return draw(...args); };
  const start = performance.now();
  for(const text of ["exam","example 4","example 4999"]) {
    el("search").value=text;
    el("search").dispatchEvent(new win.Event("input"));
  }
  while (!renders && performance.now()-start < 3000) await pause();
  assert.equal(renders,1);
  t.diagnostic("5,000 entries including debounce: "+Math.round(performance.now()-start)+" ms");
  assert.match(el("items").textContent,/Example 4999/);
  assert.doesNotMatch(el("items").textContent,/Example 4998/);
  el("clear-search").click();
  assert.equal(el("search").value,"");
});

test("optional verification and recovery form do not retain a password", async t => {
  const {el,ctx,win} = await fixture(t);
  await ctx.openSettings();
  vm.runInContext("fingerprintOn = true; drawSettings()",ctx);
  el("verify").click();
  await pause();
  assert.equal(el("verify").getAttribute("aria-checked"),"true");
  el("verify").click();
  el("verify-password").value = "fixture";
  el("verify-form").dispatchEvent(new win.Event("submit",{cancelable:true}));
  await pause();
  assert.equal(el("verify-password").value,"");
  assert.equal(el("verify").getAttribute("aria-checked"),"false");
});

test("shortcuts collapse and clear restores all entries", async t => {
  const {el,ctx} = await fixture(t);
  el("items").querySelector(".fold button").click();
  assert.equal(el("items").querySelector(".fold button").getAttribute("aria-expanded"),"false");
  assert.match(el("items").textContent,/Beta/);
  el("search").value = "alpha";
  el("search").oninput();
  assert.doesNotMatch(el("items").textContent,/Beta/);
  el("clear-search").click();
  assert.match(el("items").textContent,/Beta/);
  ctx.forget();
});

test("battery review requires explicit confirmation",async t => {
  const {ctx,el,win} = await fixture(t);
  vm.runInContext('autofillBackground=true; keep("batteryReview",true); reviewBattery()',ctx);
  assert.equal(win.localStorage.getItem("autofillBackgroundConfirmed"),null);
  el("confirm-yes").click();
  assert.equal(win.localStorage.getItem("autofillBackgroundConfirmed"),"1");
});

test("a pending next code cannot copy after the app leaves", async t => {
  const {el,win,ctx,calls} = await fixture(t);
  await ctx.openEntry("a");
  el("totp-copy").click();
  await pause();
  el("confirm-yes").click();
  assert.ok(vm.runInContext("pendingCopy != null",ctx));
  Object.defineProperty(win.document,"hidden",{value:true});
  win.document.dispatchEvent(new win.Event("visibilitychange"));
  assert.equal(vm.runInContext("pendingCopy",ctx),null);
  assert.equal(calls.includes("vault_copy_totp"),false);
});

test("large result sets render in pages", async t => {
  const list = Array.from({length:180},(_,i)=>({id:String(i),title:"Test "+i,search:"test",folder:"",kind:"login"}));
  const {el,ctx} = await fixture(t,list);
  el("search").value="test";
  ctx.drawItems();
  assert.equal(el("items").querySelectorAll(".item").length,150);
  el("items").querySelector(".plain").click();
  assert.equal(el("items").querySelectorAll(".item").length,180);
});
