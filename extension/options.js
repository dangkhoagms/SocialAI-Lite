import { DASHBOARD, localFetch } from "./privacy.js";
const $ = s => document.querySelector(s);
const status = (text, kind="") => { $("#status").textContent=text; $("#status").className=`status ${kind}`; };
$("#server-url").value=DASHBOARD;
$("#server-url").readOnly=true;
$("#btn-save").onclick=async()=>{const {settings={}}=await chrome.storage.local.get("settings");await chrome.storage.local.set({settings:{...settings,serverUrl:DASHBOARD}});status("Đích cố định: "+DASHBOARD,"ok");};
$("#btn-test").onclick=async()=>{try { const r=await localFetch("/api/health");const d=await r.json();if(!r.ok || d.app!=="SocialAI")throw new Error("Chưa tìm thấy SocialAI trên cổng 8789");status("Kết nối SocialAI OK","ok");}catch(e){status(e.message,"err");}};
$("#btn-open").onclick=()=>chrome.tabs.create({url:DASHBOARD});
status("Chỉ kết nối SocialAI tại "+DASHBOARD);
