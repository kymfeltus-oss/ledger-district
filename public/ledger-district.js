(()=>{if(document.documentElement.dataset.ldReady)return;document.documentElement.dataset.ldReady='true';
const $=id=>document.getElementById(id);
const names={cleanup:'QuickBooks cleanup',catchup:'Catch-up bookkeeping',monthly:'Monthly bookkeeping',yearend:'Year-end preparation',setup:'QuickBooks setup',reporting:'Financial reporting',controller:'Fractional Controller',cfo:'Fractional CFO',automation:'Financial automation',integration:'Systems integration',implementation:'Systems implementation',paid:'Professional consultation ($150 / hour)',general:'General service inquiry',health:'QuickBooks Health Check',cash:'Cash Flow Diagnostic',financialhealth:'Business Financial Health Review',assessment:'Financial Systems Assessment',partner:'Professional partnership'};
const dlg=$('request');let active='general';
const paidProvider=document.querySelector('[data-provider="paid"]');
if(paidProvider)fetch('/api/availability',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(data=>{
 if(data?.consultationCheckout!==true)return;
 const link=document.createElement('a');
 link.className='button';
 link.href='/appointment-calendar';
 link.textContent='Choose a $150 executive consultation';
 paidProvider.append(link);
 paidProvider.hidden=false;
}).catch(()=>{});
function openRequest(k){if(!names[k]||sending)return;active=k;receiptId=null;$('inquiry').reset();$('preferred').min=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);$('dialogtitle').textContent=names[k];$('dialogdesc').textContent=k==='paid'?'60-minute virtual consultation · $150':'Request availability and next steps.';$('status').hidden=true;$('email-draft').hidden=true;dlg.showModal()}
document.querySelectorAll('[data-service]').forEach(b=>b.addEventListener('click',()=>openRequest(b.dataset.service)));
document.querySelector('.close')?.addEventListener('click',()=>{if(!sending)dlg.close()});dlg.addEventListener('cancel',e=>{if(sending)e.preventDefault()});
document.querySelector('.menu')?.addEventListener('click',e=>{const v=$('navigation').classList.toggle('open');e.currentTarget.setAttribute('aria-expanded',String(v))});document.querySelectorAll('nav a').forEach(a=>a.addEventListener('click',()=>{$('navigation').classList.remove('open');document.querySelector('.menu').setAttribute('aria-expanded','false')}));
$('problem')?.addEventListener('change',()=>{const k=$('problem').value;$('match-result').textContent=k?'Recommended: '+names[k]:'';$('match-go').disabled=!k});$('match-go')?.addEventListener('click',()=>openRequest($('problem').value));
const serviceNames={cleanup:'QuickBooks Rescue',catchup:'Catch-Up Bookkeeping',monthly:'Monthly Bookkeeping',yearend:'Year-End Financial Cleanup',setup:'QuickBooks Setup',reporting:'Financial Reporting',controller:'Fractional Controller',cfo:'Fractional CFO',automation:'Financial Automation',integration:'Systems Integration',implementation:'Systems Implementation',paid:'Professional Consultation',general:'Other',health:'QuickBooks Health Check',cash:'Cash Flow Diagnostic',financialhealth:'Business Financial Health Review',assessment:'Financial Systems Assessment',partner:'Professional Partnerships'};
let sending=false, online=false, receiptId=null;
const submitButton=$('inquiry').querySelector('button[type="submit"]');
fetch('/api/website-inquiry',{cache:'no-store',credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(d=>{if(d?.enabled===true&&globalThis.crypto?.randomUUID){online=true;submitButton.textContent='Submit inquiry';}}).catch(()=>{});
function draft(message){
  const link=$('email-draft'), status=$('status');
  const subject='Ledger District inquiry — '+serviceNames[active];
  const body=`Service: ${serviceNames[active]}\nName: ${$('name').value.trim()}\nEmail: ${$('email').value.trim()}\nPreferred date: ${$('preferred').value||'Flexible'}\nObjective: ${$('notes').value}`;
  link.href='mailto:info@ledgerdistrict.com?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(body);
  link.hidden=false;status.hidden=false;status.textContent=message;
}
$('inquiry').addEventListener('submit', async e=>{
  e.preventDefault(); if(sending||$('website').value||!$('privacy').checked)return;
  const status=$('status');
  if(!online){draft('Your email draft is ready. Open your email application and send it, or call 945-418-7325. Nothing has been submitted yet.');return;}
  sending=true;submitButton.disabled=true;$('email-draft').hidden=true;status.hidden=false;status.textContent='Submitting your inquiry…';
  const controls=[...$('inquiry').querySelectorAll('input,select')];const oldDisabled=controls.map(c=>c.disabled);
  controls.forEach(c=>c.disabled=true);
  receiptId ||= crypto.randomUUID();
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),20000);
  try{
    const data={id:receiptId,name:$('name').value,email:$('email').value,service:active,path:location.pathname,objective:$('notes').value,preferred:$('preferred').value,privacy:$('privacy').checked,website:''};
    const r=await fetch('/api/website-inquiry',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:controller.signal,credentials:'same-origin'});
    const result=await r.json();
    if(!r.ok||result.ok!==true||result.receipt_id!==receiptId)throw Error('Unverified delivery');
    status.textContent='Inquiry received. Reference: '+receiptId+'. We will review your request. No appointment or payment has been confirmed.';
  }catch{draft('We could not verify online delivery. You may retry this request or send an email draft instead. No appointment or payment has been confirmed.');}
  finally{clearTimeout(timer);controls.forEach((c,i)=>c.disabled=oldDisabled[i]);sending=false;submitButton.disabled=false;}
});
$('inquiry').addEventListener('input',()=>{if(!sending){receiptId=null;$('email-draft').hidden=true;$('status').hidden=true;}});
const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(n);
document.querySelectorAll('[data-calc]').forEach(form=>{const output=form.querySelector('output');form.addEventListener('input',()=>output.textContent='');form.addEventListener('submit',e=>{e.preventDefault();const v=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,Number(v)]));if(Object.values(v).some(n=>!Number.isFinite(n)))return;let result='';if(form.dataset.calc==='cleanup')result=money(v.months*v.hours*v.rate)+' estimated labor cost';if(form.dataset.calc==='roi'){const cost=v.setup+v.ongoing*12,net=v.hours*v.rate*12-cost;result=money(net)+' first-year net value. '+(cost>0?(net/cost*100).toFixed(1)+'% ROI.':'ROI is undefined when cost is zero.');}if(form.dataset.calc==='break'){const margin=Math.round(v.price*100)-Math.round(v.variable*100);result=margin>0?Math.ceil(Math.round(v.fixed*100)/margin).toLocaleString('en-US')+' units to break even':'Selling price must exceed variable cost.';}output.textContent=result})});
})();
