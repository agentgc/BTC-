"""Fake market whose price is exactly fair. A sound backtest must NOT find an edge here."""
import json,math,os,random,subprocess,sys,tempfile,shutil
rnd=random.Random(int(sys.argv[1]) if len(sys.argv)>1 else 3)
d=tempfile.mkdtemp();shutil.copy('rules.json',d);shutil.copy('original.json',d);os.mkdir(d+'/learn');shutil.copy('learn/train.py',d+'/learn')
T0=1700000100//900*900;N=14*86400//10;sg=2.6e-5;x=[math.log(50000)]
for _ in range(N): x.append(x[-1]+rnd.gauss(0,sg*math.sqrt(10)))
px=lambda i:math.exp(x[i]);tw=lambda i:sum(px(j) for j in range(i-5,i+1))/6
C=[]
for i in range(0,N-6,6):
    s=[px(j) for j in range(i,i+7)];C.append(dict(t=T0+i*10,lo=min(s),hi=max(s),o=s[0],c=s[-1],v=rnd.uniform(1,9)))
Phi=lambda z:.5*math.erfc(-z/math.sqrt(2));cache={}
for tf,L in((300,(240,180,120,60)),(900,(720,480,240,120,60))):
    for i in range(720,N-tf//10,tf//10):
        K,F=tw(i),tw(i+tf//10);m={}
        for l in L: j=i+(tf-l)//10;m[str(l)]=round(min(.99,max(.01,Phi(math.log(px(j)/K)/(sg*math.sqrt(l-40))))),2)
        st=T0+i*10;cache[f'btc-updown-{tf//60}m-{st}']=dict(tf=tf,start=st,K=K,final=F,y=int(F>=K),mkt=m)
json.dump(cache,open(d+'/learn/poly_cache.json','w'));json.dump(C,open(d+'/c.json','w'))
subprocess.run([sys.executable,d+'/learn/train.py'],check=True,env={**os.environ,'CANDLES_FILE':d+'/c.json'},stdout=subprocess.DEVNULL)
r=json.load(open(d+'/report.json'))['model'];g=r['gate'];live=r['variants'][0]
print('gate',g,'| live rule n',live['n'],'roi',live.get('roi'),'| learned-market',r['score']['learnedMinusMarket'])
for b in r['bands']: print('  edge %5.2f..%.2f n %4d win %s need %s'%(b['lo'],b['hi'],b['n'],b.get('win'),b.get('need')))
assert not g['beatsMarket'] and not g['edgeProven'],'harness invented an edge'
print('OK: no edge found in a fair market')
