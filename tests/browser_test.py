"""Drives the real page in Chrome with fake feeds. Needs: pip install playwright, Chrome. Run from the repo root."""
import http.server,json,os,shutil,sys,threading,time
sys.path.insert(0,'tests')
from mock import Mock
from playwright.sync_api import sync_playwright
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(s,*a):pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Q);URL=f'http://127.0.0.1:{srv.server_port}/';threading.Thread(target=srv.serve_forever,daemon=True).start()
SHOT=os.environ.get('SHOTS');LED="JSON.parse(localStorage.ledger3||'{}')"
def check(n,ok,info=''):
    print(('PASS ' if ok else 'FAIL ')+n,info if not ok else '');check.bad+=not ok
check.bad=0
def run(ms,ps,sec):
    e=time.time()+sec
    while time.time()<e:
        for m in ms:m.pump()
        for p in ps:p.wait_for_timeout(200)
def mid():  # wait for a quiet stretch of the 5-minute window
    while not 25<time.time()%300<205: time.sleep(1)
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.environ.get('CHROME','/usr/bin/google-chrome'))
    def page(ctx=None,setup=None,init=None,**k):
        m=Mock();setup and setup(m);c=ctx or b.new_context(**k)
        if init:c.add_init_script(init)
        p=c.new_page();p.route('**/*',m.route);p.route_web_socket('**/*',m.wsroute);p.errs=[]
        p.on('pageerror',lambda e:p.errs.append(str(e)));p.on('console',lambda e:e.type=='error' and 'Failed to load' not in e.text and 'ERR_' not in e.text and p.errs.append(e.text))
        p.on('dialog',lambda d:d.accept());p.goto(URL);return m,p,c
    edge=lambda m:(setattr(m,'price',50000),setattr(m,'K',50000-edge.k*(260-time.time()%300)**.5),setattr(m,'up',(.60,.61)))
    edge.k=3.5;mid()
    old="if(!localStorage.ledger)localStorage.setItem('ledger',JSON.stringify({trades:[{pl:1},{pl:2}]}));if(!localStorage.set)localStorage.setItem('set','{\"minEdge\":0,\"risk\":100}')"
    for edge.k in (3.5,2.6,4.5):  # the fake chart's mood changes with the clock, so try a few distances
        mid();m,p,c=page(setup=edge,init=old);run([m],[p],5);T=p.evaluate(LED+'.trades')
        if T:break
    check('BUY placed once',len(T)==1,T)
    check('still visible after 5s','Paper bet open: Up' in (p.inner_text('#c300 .verdict'),p.inner_text('#c900 .verdict')),p.inner_text('main'))
    check('other card blocked by open bet',any(w in p.inner_text('main') for w in('Bet open','too good','Need 7')));check('old contest settings ignored',T and T[0]['stake']<=2)
    check('old ledger untouched',p.evaluate("JSON.parse(localStorage.ledger).trades.length")==2)
    p.click('#c300 summary');run([m],[p],2);check('market text cannot run code',p.evaluate('window.XSS')is None and '<img' in p.inner_text('#c300 .nums'))
    n=p.evaluate("(async()=>{let k=0;const o=new MutationObserver(r=>k+=r.reduce((a,x)=>a+[...x.removedNodes].filter(n=>n.tagName=='CANVAS'||n.tagName=='SECTION').length,0));o.observe(document.body,{childList:true,subtree:true});await new Promise(r=>setTimeout(r,2500));return k})()");check('cards and charts are not rebuilt',n==0,n)
    slug=T[0]['slug'];m.closed[slug]='Up';p.evaluate("()=>{const d=Date.now;Date.now=()=>d()+1e6}");m.off=1000;run([m],[p],9)
    T=p.evaluate(LED+'.trades');check('settles and pays',T[0]['out']=='Up' and T[0]['pl']>0,T[0]);L=p.evaluate(LED);check('shadow tests settle',L['agg'].get('live@'+json.load(open('rules.json'))['version']+'',{}).get('n')==1,L['agg'])
    p.click('[data-act=wipe]');run([m],[p],3);check('reset does not crash',not p.errs,p.errs)
    mid();no=lambda m:(setattr(m,'price',50000),setattr(m,'K',50000),setattr(m,'up',(.49,.50)))
    m1,p1,c=page(setup=no);run([m1],[p1],3);p1.evaluate("document.querySelectorAll('details').forEach(d=>d.open=true)");p1.click('[data-act=start]');p1.wait_for_timeout(300);check('contest started',p1.evaluate(LED+'.active')is not None)
    m2,p2,_=page(ctx=c,setup=no);run([m1,m2],[p1,p2],3);p1.select_option('[data-o=side]','Down');p1.fill('[data-o=stake]','5');p1.click('[data-act=arm]');run([m1,m2],[p1,p2],4)
    T=p1.evaluate(LED+'.trades');check('two tabs: one-time bet fires once',len(T)==1 and T[0]['kind']=='one-time' and T[0]['side']=='Down',T)
    p1.reload();p1.evaluate("document.querySelectorAll('details').forEach(d=>d.open=true)");run([m1,m2],[p1,p2],4);check('reload does not refire',len(p1.evaluate(LED+'.trades'))==1);check('contest panel has status','Most you can stake' in p1.inner_text('#contest'))
    if SHOT:p1.screenshot(path=SHOT+'/contest.png',full_page=True)
    mid();m,p,_=page(setup=lambda m:(edge(m),setattr(m,'official',False)));run([m],[p],3);p.evaluate("document.querySelector('#c300 details').open=true");run([m],[p],3);check('estimated strike warning','need 2 more points' in p.text_content('#c300'),p.inner_text('#c300'));check('needs 9 when estimated','+9' in p.text_content('#c300 .edges'))
    for h,want in(('gamma-api.polymarket.com','Polymarket error'),('api.exchange.coinbase.com','History loading')):
        m,p,_=page(setup=lambda m:(edge(m),m.fail.add(h)));run([m],[p],4);check(h+' down: says so, no bet',want in p.inner_text('#feeds') and not p.evaluate(LED+'.trades?.length') and not p.errs,(p.inner_text('#feeds'),p.errs))
    m,p,_=page(setup=edge);p.wait_for_timeout(4000);check('no prices: no bet',not p.evaluate(LED+'.trades?.length') and 'No bet' in p.inner_text('#c300'))
    m,p,_=page(setup=edge,init="Storage.prototype.setItem=()=>{throw Error('full')}");run([m],[p],4);check('storage blocked: bets off','not saving data' in p.inner_text('#alert') and 'Paper bet open' not in p.inner_text('main'))
    mid();m,p,_=page(setup=no,viewport={'width':375,'height':812},device_scale_factor=2,is_mobile=True);run([m],[p],5);check('phone: no sideways scroll',p.evaluate('document.documentElement.scrollWidth')<=375,p.evaluate('document.documentElement.scrollWidth'))
    ms=p.evaluate("performance.getEntriesByType('longtask').length");kb=p.evaluate("performance.getEntriesByType('resource').filter(r=>r.name.startsWith(location.origin)).reduce((a,r)=>a+r.transferSize,0)");print('own files KB',round(kb/1024))
    p.click('#tabs [data-tf="3600"]');run([m],[p],1);h=p.inner_text('#c3600');check('hourly tab opens, watching only',p.is_visible('#c3600') and not p.is_visible('#c300') and 'Watching only' in h,h)
    check('hourly link is spelled out',p.get_attribute('#c3600 a','href').startswith('https://polymarket.com/event/bitcoin-up-or-down-') and p.get_attribute('#c3600 a','href').endswith('-et'),p.get_attribute('#c3600 a','href'))
    if SHOT:p.screenshot(path=SHOT+'/phone.png',full_page=True)
    m,p,_=page(setup=edge,viewport={'width':1100,'height':900});run([m],[p],5)
    if SHOT:p.screenshot(path=SHOT+'/desk.png',full_page=True)
    b.close()
print('FAILED' if check.bad else 'ALL PASSED',check.bad);sys.exit(check.bad>0)
