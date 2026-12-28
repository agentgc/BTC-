"""Mocked feeds for browser tests. No real prices: everything here is fake."""
import json,time,re
from urllib.parse import urlparse,parse_qs
class Mock:
    def __init__(s): s.price=50000.;s.K=49960.;s.up=(.60,.61);s.closed={};s.official=True;s.fail=set();s.ws=[];s.weights=None;s.off=0
    def now(s): return time.time()+s.off
    def book(s,side):
        b,a=s.up
        if side=='Down': b,a=round(1-a,3),round(1-b,3)
        return b,a
    def event(s,slug):
        out=s.closed.get(slug)
        meta={}
        if s.official: meta['priceToBeat']=s.K
        if out: meta['finalPrice']=s.K+(5 if out=='Up' else -5)
        return {"eventMetadata":meta,"markets":[{"closed":bool(out),"outcomes":'["Up","Down"]',"outcomePrices":json.dumps(["1","0"] if out=='Up' else ["0","1"] if out else ["0.6","0.4"]),"clobTokenIds":json.dumps([slug+':Up',slug+':Down']),"feeSchedule":{"rate":.05},"orderMinSize":5,"description":"<img src=x onerror=window.XSS=1>rules"}]}
    def route(s,r):
        u=urlparse(r.request.url);h=u.hostname
        if h in('localhost','127.0.0.1'): return r.continue_()
        if h in s.fail: return r.abort()
        J=lambda d,c=200:r.fulfill(status=c,content_type='application/json',headers={'access-control-allow-origin':'*'},body=json.dumps(d))
        if h=='gamma-api.polymarket.com': return J(s.event(u.path.split('/')[-1]))
        if h=='clob.polymarket.com':
            b,a=s.book(parse_qs(u.query)['token_id'][0].split(':')[1]);return J({"bids":[{"price":str(b),"size":"500"}],"asks":[{"price":str(a),"size":"500"},{"price":str(round(a+.01,3)),"size":"900"}]})
        if h=='data-api.binance.vision':
            import math;n=int(parse_qs(u.query)['limit'][0]);hr='interval=1h' in u.query;st=3600 if hr else 60;t0=int(s.now())//st*st;f=lambda t:s.price-25+18*math.sin(t/60*1.3)
            return J([[(t0-st*i)*1000,str(s.K if hr else f(t0-60*i)),str(s.price+4),str(s.price-60),str(s.price if hr else f(t0-60*i)),"3",0,"0",0,"0","0","0"] for i in range(n-1,-1,-1)])
        if h=='api.exchange.coinbase.com':
            t0=int(s.now())//60*60;import math
            f=lambda t:s.price-25+18*math.sin(t/60*1.3)
            return J([[t0-60*i,f(t0-60*i)-4,f(t0-60*i)+4,f(t0-60*i),f(t0-60*i),3.0] for i in range(300)])
        return r.abort()
    def wsroute(s,ws):
        u=ws.url
        s.ws.append(ws)
        ws.on_message(lambda m:None)
    def pump(s):
        for w in s.ws:
            try:
                if 'binance' in w.url: w.send(json.dumps({"k":{"t":int(s.now())//3600*3600000,"o":str(s.K),"c":str(s.price)}}))
                if 'coinbase' in w.url: w.send(json.dumps({"type":"ticker","price":str(s.price)}))
                if 'kraken' in w.url: w.send(json.dumps({"channel":"ticker","data":[{"last":s.price+1}]}))
                if 'bitstamp' in w.url: w.send(json.dumps({"event":"trade","data":{"price":s.price-1,"amount":.1,"type":0}}))
            except Exception: pass
