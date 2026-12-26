// THESEUS 1.0 / deterministic circuit experiment. No external runtime.
(function(root) {
'use strict';
const clamp=(v,l=0,h=1)=>Math.max(l,Math.min(h,v));
const TICKS=12;
function validate(g){
  const n=g?.nodes?.length;
  if(!Array.isArray(g?.nodes)||n<4||n>300||!Array.isArray(g.edges)||!g.edges.length||g.edges.length>20000)
    throw Error('Expected 4–300 cells and 1–20,000 directed connections.');
  for(const node of g.nodes)if(typeof node?.name!=='string'||typeof node.group!=='string'||node.name.length>150||node.group.length>80)throw Error('Each cell needs a name and a group.');
  for(const e of g.edges)if(!Array.isArray(e)||e.length!==3||!Number.isInteger(e[0])||!Number.isInteger(e[1])||e[0]<0||e[1]<0||e[0]>=n||e[1]>=n||!Number.isFinite(e[2])||Math.abs(e[2])>1)throw Error('Invalid edge indices or normalized weight.');
  return g;
}
class Brain {
  static validate=validate;
  constructor(graph){
    this.g=validate(graph);
    const n=this.n=graph.nodes.length,mid=this.mid=Math.floor(n/2);
    const arr=()=>new Float64Array(n);
    this.edges=graph.edges;
    this.aff=arr(); this.out=arr();this.v=arr();this.mixV=arr();
    this.pre=arr(); this.hpre=arr();this.actual=arr();this.hybrid=arr();
    this.mem=arr();this.hmem=arr();this.drive=arr();this.alpha=arr();
    this.a=arr();this.b=arr();this.offset=arr();this.occ=arr();
    // Reused, one-minute observations for the formula sheet. These values
    // never feed the next step or enter the public snapshot/export format.
    this.trace={teacherInput:arr(),hybridInput:arr(),teacherV:arr(),hybridV:arr(),
      a:arr(),b:arr(),offset:arr(),previous:arr(),prediction:arr(),
      hits:new Uint8Array(n),alt:new Uint8Array(n)};
    this.order=Array.from({length:n},(_,i)=>i);
    // Seeded permutation. The same cells are replaced at the same time in every replay.
    let seed=127;
    for(let i=n-1;i>0;i--){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const j=seed%(i+1);
      [this.order[i],this.order[j]]=[this.order[j],this.order[i]];}
    for(let i=0;i<n;i++){
      this.aff[i]=i%2===0?1:-1; this.a[i]=.75;this.offset[i]=-.04;
      this.v[i]=this.mixV[i]=(i*.61803398875)%1;
    }
    // Readout follows assigned polarity projected through measured weights.
    for(const [i,j,w] of graph.edges)if(i<mid&&j>=mid)this.out[j]+=this.aff[i]*w;
    let norm=0;
    for(let i=mid;i<n;i++){
      if(Math.abs(this.out[i])<1e-5)this.out[i]=.15*this.aff[i];
      norm+=Math.abs(this.out[i]);
    }
    this.norm=norm;this.last=null;this.avg=0;
  }
  step(bar,fraction=0){
    const {price,high,low,volume}=bar;
    if(![price,high,low,volume,fraction].every(Number.isFinite)||price<=0||low<=0||high<price||low>price||volume<0)throw Error('Invalid neural input');
    const ret=Math.tanh(320*Math.log(price/(this.last||price)));
    const range=Math.tanh(180*(high-low)/price);
    const vol=Math.tanh(Math.log((1+volume)/(1+(this.avg||volume))));
    this.last=price;this.avg=this.avg?this.avg*.96+.04*volume:volume;
    const {n,mid,actual,hybrid,drive,v,mixV,mem,hmem,alpha,a,b,offset,pre,hpre,trace}=this;
    // 1% of total response weight per elapsed day. A partial cell is blended.
    const blend=clamp(fraction)*n;
    for(let k=0;k<n;k++)alpha[this.order[k]]=clamp(blend-k);
    for(let i=0;i<n;i++){
      drive[i]=i<mid?clamp(.475+.35*ret*this.aff[i]+.13*(range-.4)*((i%3)-1)+.09*vol*(i%4<2?1:-1),.01,.99):.095;
      pre[i]=drive[i];hpre[i]=drive[i];
    }
    // Delayed rate coupling for recurrent imported graphs. Delta -> PEN acts within this minute.
    for(let l=0;l<this.edges.length;l++){
      const [i,j,w]=this.edges[l];if(i<mid&&j>=mid)continue;
      pre[j]+=w*actual[i];hpre[j]+=w*hybrid[i];
    }
    let spikes=0,active=0,read=0,orig=0;
    for(let i=0;i<n;i++){
      if(i===mid)for(let l=0;l<this.edges.length;l++){
        const [u,j,w]=this.edges[l];if(u>=mid||j<mid)continue;
        pre[j]+=w*actual[u];hpre[j]+=w*hybrid[u];
      }
      const x=clamp(pre[i]),y=clamp(hpre[i]),p=alpha[i];
      let z=v[i],q=mixV[i],hits=0,alt=0;
      trace.teacherInput[i]=x;trace.hybridInput[i]=y;
      trace.teacherV[i]=z;trace.hybridV[i]=q;
      // Leaky integrate-and-fire teacher and the still-present fraction in the hybrid.
      for(let k=0;k<TICKS;k++){
        z=.84*z+x;if(z>=1){hits++;z-=1;}
        if(p<1){q=.84*q+y;if(q>=1){alt++;q-=1;}}
      }
      v[i]=z;mixV[i]=q;
      const teacher=hits/TICKS;
      // One causal adaptive linear rate unit per cell. Predict BEFORE updating.
      const prediction=clamp(a[i]*y+b[i]*hmem[i]+offset[i]);
      trace.a[i]=a[i];trace.b[i]=b[i];trace.offset[i]=offset[i];
      trace.previous[i]=hmem[i];trace.prediction[i]=prediction;
      trace.hits[i]=hits;trace.alt[i]=alt;
      const err=teacher-(a[i]*x+b[i]*mem[i]+offset[i]);
      a[i]=clamp(a[i]+.028*err*x,-1.5,1.5);
      b[i]=clamp(b[i]+.028*err*mem[i],-1,1);
      offset[i]=clamp(offset[i]+.028*err,-.6,.6);
      actual[i]=mem[i]=teacher;hybrid[i]=hmem[i]=(1-p)*alt/TICKS+p*prediction;
      spikes+=hits;if(hits>0)active++;
      if(i>=mid){read+=this.out[i]*(hybrid[i]-.4);orig+=this.out[i]*(teacher-.4);}
    }
    const signal=Math.tanh(4*read/this.norm),originalSignal=Math.tanh(4*orig/this.norm);
    return {signal,originalSignal,activity:Array.from(hybrid),spikes,active,replaced:Math.floor(blend+1e-9),fraction:blend/n};
  }
}
root.Brain=Brain;if(typeof module!=='undefined')module.exports=Brain;
})(globalThis);
