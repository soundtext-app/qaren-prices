/**
 * qaren price collector — runs on a GitHub Actions runner every few hours.
 * Opens each store's search page in headless Chromium,
 * pulls the same fields the app's in-WebView extractors use, and writes:
 *   data/latest.json   snapshot for the app
 *   data/history/<date>.json   one file per day (price history)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const QUERIES = JSON.parse(process.env.QAREN_QUERIES || '[]');
const STORES = {
  jumia:  q => `https://www.jumia.com.eg/catalog/?q=${encodeURIComponent(q)}`,
  noon:   q => `https://www.noon.com/egypt-en/search/?q=${encodeURIComponent(q)}`,
  raya: q => `https://www.rayashop.com/en/search?q=${encodeURIComponent(q)}`,
  amazon: q => `https://www.amazon.eg/s?k=${encodeURIComponent(q)}&language=en_AE`,
};

const PRICE_HELPERS = `
function ar2en(s){return String(s==null?'':s).replace(/[\\u0660-\\u0669]/g,function(c){return String.fromCharCode(c.charCodeAt(0)-1632+48);}).replace(/\\u066B/g,'.').replace(/\\u066C/g,',').replace(/\\u00A0/g,' ');}
function toNum(s){if(s==null)return null;var t=ar2en(s).replace(/[^\\d.,]/g,'').replace(/,/g,'');var v=parseFloat(t);return (isFinite(v)&&v>0)?v:null;}
function priceFromText(t){if(!t)return null;var s=ar2en(t);var m=s.match(/(?:EGP|LE|\\u062C\\u0646\\u064A\\u0647|\\u062C\\.?\\s*\\u0645\\.?)\\s*([\\d][\\d,]*(?:\\.\\d+)?)/i);if(!m)m=s.match(/([\\d][\\d,]*(?:\\.\\d+)?)\\s*(?:EGP|LE|\\u062C\\u0646\\u064A\\u0647|\\u062C\\.?\\s*\\u0645\\.?)/i);return m?toNum(m[1]):null;}
`;

const EXTRACT = {
  jumia: `(function(){${PRICE_HELPERS}
    var out=[],seen={},cards=document.querySelectorAll('article.prd');
    for(var i=0;i<cards.length;i++){var c=cards[i],a=c.querySelector('a.core[href]');if(!a)continue;
      var href=a.getAttribute('href')||'';if(href.indexOf('.html')<0)continue;
      var u=href.indexOf('http')===0?href:'https://www.jumia.com.eg'+href;if(seen[u])continue;seen[u]=1;
      var n=(a.getAttribute('data-gtm-name')||'').trim();var pe=c.querySelector('.prc');
      var p=pe?priceFromText(pe.innerText):null;if(p===null)p=priceFromText((c.innerText||'').slice(0,300));
      var im=c.querySelector('img.img')||c.querySelector('.img-c img');var iu=im?(im.getAttribute('data-src')||im.getAttribute('src')||''):'';
      if(iu.indexOf('//')===0)iu='https:'+iu;
      var gEl=c.querySelector('[data-gtin],[data-ean],[itemprop="gtin13"]');
      var g=gEl?String(gEl.getAttribute('data-gtin')||gEl.getAttribute('data-ean')||gEl.textContent||'').replace(/\\D/g,''):'';
      if(n&&u)out.push({n:n,p:p,u:u,i:iu,g:(g.length>=8?g:'')});}
    return JSON.stringify(out);})()`,
  noon: `(function(){${PRICE_HELPERS}
    var out=[],seen={},links=document.querySelectorAll('a[href*="/p/"]');
    for(var i=0;i<links.length;i++){var a=links[i],href=a.getAttribute('href')||'';if(!/\\/p\\/?/.test(href))continue;
      var u=href.indexOf('http')===0?href:'https://www.noon.com'+href;var base=u.split('?')[0];if(seen[base])continue;seen[base]=1;
      var box=a.closest('div[class*="_productBox"], div[class*="productContainer"], li')||a;
      var im=box.querySelector('img[src*="nooncdn.com/p/"]');var n=im&&im.alt?im.alt.trim():'';
      var p=null;var prEl=box.querySelector('[class*="priceNow"],[class*="sellingPrice"]');
      if(prEl)p=priceFromText(prEl.textContent);if(p===null)p=priceFromText(box.innerText||'');
      var iu=im?(im.getAttribute('src')||''):'';if(iu.indexOf('//')===0)iu='https:'+iu;
      if(n&&u)out.push({n:n,p:p,u:base,i:iu,g:''});}
    return JSON.stringify(out);})()`,
  amazon: `(function(){${PRICE_HELPERS}
    var out=[],seen={},cards=document.querySelectorAll('div[data-component-type="s-search-result"]');
    for(var i=0;i<cards.length;i++){var c=cards[i],asin=c.getAttribute('data-asin')||'';if(!asin||seen[asin])continue;
      var h2=c.querySelector('h2');var n=h2?(h2.innerText||'').trim():'';if(!n)continue;
      var pe=c.querySelector('.a-price:not(.a-text-price) .a-offscreen')||c.querySelector('.a-price .a-offscreen');
      var p=pe?priceFromText(pe.textContent):null;
      var im=c.querySelector('img.s-image');var iu=im?(im.getAttribute('src')||''):'';
      seen[asin]=1;out.push({n:n,p:p,u:'https://www.amazon.eg/dp/'+asin,i:iu,g:''});}
    return JSON.stringify(out);})()`,
  raya: `(function(){${PRICE_HELPERS}
    var out=[],cards=document.querySelectorAll('article.ProductCardPlpGrid, .ProductCardPlpGrid');
    for(var i=0;i<cards.length;i++){
      var c=cards[i];
      var a=c.querySelector('a.ProductCardPlpGrid__ImageLink[href], a[href]'); if(!a) continue;
      var href=a.getAttribute('href')||''; if(href.indexOf('/en/')<0) continue;
      var nEl=c.querySelector('.ProductCardPlpGrid__Name'); var n=nEl?nEl.textContent.trim():'';
      var pEl=c.querySelector('.ProductCardPlpGrid__Price .text-primary-500');
      var p=pEl?priceFromText(pEl.textContent):null;
      var oEl=c.querySelector('.ProductCardPlpGrid__Price .line-through'); var op=oEl?priceFromText(oEl.textContent):null;
      var im=c.querySelector('img.ProductCardPlpGrid__Thumb')||c.querySelector('img'); var iu=im?(im.getAttribute('src')||''):'';
      if(n&&p) out.push({n:n,p:p,op:op,u:href.indexOf('http')===0?href:'https://www.rayashop.com'+href,i:iu,g:''});
    }
    return JSON.stringify(out);})()`,

};

async function scrapeStore(browser, store, query) {
  const page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1366, height: 900 },
  });
  try {
    const response = await page.goto(STORES[store](query), { waitUntil: 'domcontentloaded', timeout: 45000 });
    if ([403,429].includes(response?.status()) || /just a moment|attention required/i.test(await page.title())) {console.log(store+' access blocked; no further requests this run'); return null;}
    if (!response || !response.ok()) throw new Error('HTTP '+response?.status());
    const sel = { raya: '.ProductCardPlpGrid__Name', jumia: 'article.prd', noon: 'a[href*="/p/"]', amazon: 'div[data-component-type="s-search-result"]' }[store];
    await page.waitForSelector(sel, { timeout: 12000 }).catch(() => {});
    const raw = await page.evaluate(EXTRACT[store]);
    return JSON.parse(raw).filter(o=>Number.isFinite(o.p)&&o.p>0&&o.n&&o.u).slice(0,40);
  } catch (e) {
    console.error(store, query, 'FAILED', e.message);
    return [];
  } finally {
    await page.close().catch(() => {});
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chromium' });
  const active = (process.env.QAREN_STORES || Object.keys(STORES).join(',')).split(',').filter(s=>STORES[s]);
  let prior={}; try { prior=JSON.parse(fs.readFileSync('data/latest.json','utf8')); } catch (e) { if(e.code!=='ENOENT') throw e; }
  const d=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const today=['year','month','day'].map(k=>d.find(x=>x.type===k).value).join('-');
  const snapshot = { updated: new Date().toISOString(), queries: {}, stores: {} };

  const daily={updated:snapshot.updated,queries:{}};
  for (const store of active) {
    let challenged=false;
    for (const q of QUERIES) {
      snapshot.queries[q] ||= {};
      daily.queries[q] ||= {};
      let items=[];
      if(!challenged) {
        const result=await scrapeStore(browser,store,q);
        if(result===null) challenged=true; else items=result;
      }
      const captured=new Date().toISOString();
      items=items.map(o=>({...o,t:captured}));
      const previous=prior.queries?.[q]?.[store] || [];
      snapshot.queries[q][store] = items.length ? items : previous.filter(o=>o.p>0&&o.u).map(o=>({...o,t:o.t||prior.updated,stale:true}));
      if(items.length) daily.queries[q][store]=items;
      snapshot.stores[store] = snapshot.stores[store] || { ok: 0, failed: 0 };
      if (items.length) snapshot.stores[store].ok++; else snapshot.stores[store].failed++;
      console.log(`${store} "${q}": ${items.length} items`);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  await browser.close();

  fs.mkdirSync('data/history', { recursive: true });
  fs.writeFileSync('data/latest.json', JSON.stringify(snapshot));
  const hist=path.join('data/history',today+'.json');
  let history={queries:{}}; if(fs.existsSync(hist)) history=JSON.parse(fs.readFileSync(hist,'utf8'));
  for(const q of Object.keys(daily.queries)) history.queries[q]={...history.queries[q],...daily.queries[q]};
  if(Object.values(history.queries).some(x=>Object.keys(x).length)) fs.writeFileSync(hist,JSON.stringify({...history,updated:daily.updated}));
  console.log('written data/latest.json and data/history/' + today + '.json');
})();
