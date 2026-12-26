(function(root){
'use strict';
const DAY=86400000;
function csv(raw){
  const [header,...lines]=raw.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  const fields=header.toLowerCase().split(',').map(s=>s.trim());
  const ids=['time','price','high','low','volume'].map(k=>fields.indexOf(k));
  if(ids.includes(-1)||!lines.length||lines.length>144001)throw Error('Use 1–144001 rows with time,price,high,low,volume.');
  const bars=[];let last=-1;
  for(const l of lines){
    const row=l.split(',');
    const [time,price,high,low,volume]=ids.map(i=>row[i]?.trim()?Number(row[i]):NaN);
    if(!Number.isSafeInteger(time)||time<0||time>253402300740000||time%60000||time<=last||![price,high,low,volume].every(Number.isFinite)||low<.0001||high>800000||high<price||low>price||volume<0)
      throw Error('Invalid row '+(bars.length+2)+'. Use increasing UTC minute timestamps (ms) and valid SOL / USD values.');
    bars.push({time,price,high,low,volume});last=time;
  }
  return {source:'CSV',bars};
}
class Run{
  constructor(tape,graph){
    this.tape=tape;this.graph=graph;this.full=!!tape.records;
    this.bars=this.full?tape.records.map(r=>r.bar):tape.bars;
    if(!this.bars?.length)throw Error('Empty feed.');
    this.end=this.bars.length-1;
    this.start=this.bars[0].time;
    this.init();
  }
  init(){
    this.i=-1;this.quoteDiff=0;this.fillDiff=0;this.nonzero=0;this.quotes=[];this.fills=[];this.gaps=0;
    this.book=new root.Market();this.net=this.full?null:new root.Brain(this.graph);
    this.curves={pnl:[],excess:[],drawdown:[]};
    for(const key in this.curves)for(let k=0;k<3;k++)this.curves[key].push(new Float64Array(this.end+1));
  }
  seek(n){
    n=Math.max(0,Math.min(this.end,Math.floor(n)));
    if(n<this.i)this.init();
    for(let i=this.i+1;i<=n;i++){
      const bar=this.bars[i];
      if(i&&bar.time-this.bars[i-1].time!==60000)this.gaps++;
      const snap=this.full?this.tape.records[i]:this.net.step(bar,Math.min(1,(bar.time-this.start)/(100*DAY)));
      const {rows,fills}=this.book.step(bar,snap.signal);
      const [fly,,off]=rows;
      if(snap.signal!==0)this.nonzero++;
      if(fly.bid!==off.bid||fly.ask!==off.ask)this.quoteDiff++;
      if(fills.length){
        const x=fills.find(f=>f.id==='fly'),y=fills.find(f=>f.id==='control');
        if(x?.price!==y?.price||x?.side!==y?.side||x?.size!==y?.size)this.fillDiff++;
      }
      for(let j=0;j<3;j++){
        this.curves.pnl[j][i]=rows[j].pnl;this.curves.excess[j][i]=rows[j].excess;
        this.curves.drawdown[j][i]=rows[j].drawdown;
      }
      if(n-i<100)this.quotes.push(...rows);
      if(fills.length)this.fills.push(...fills);
      if(i===n){this.snap=snap;this.rows=rows;this.bar=bar;this.i=n;}
    }
    this.quotes=this.quotes.slice(-300);
    return this;
  }
  export(){
    const base={source:this.tape.source,rows:this.rows};
    return this.full?{...base,version:2,meta:this.tape.meta,records:this.tape.records.slice(0,this.i+1)}
      :{...base,version:1,graph:this.graph,bars:this.bars.slice(0,this.i+1)};
  }
}
root.Tape={Run,csv,DAY};
if(typeof module!=='undefined')module.exports=root.Tape;
})(globalThis);
