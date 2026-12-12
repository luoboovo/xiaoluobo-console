// 骰子大冒险的玻璃骰子：用 WebGL 逐像素算折射、反射和透过去看到的背面点数，两颗画在同一块透明画布上。
// 圆角方块的求交是直接解方程，不做步进，所以很省；电脑没有 WebGL 时退回到平面的半透明骰子。
(function(){
  const VERT='attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const FRAG=`
precision highp float;
uniform vec2 res;uniform float viewHeight,samples;uniform vec3 pos[2];uniform mat3 rot[2];uniform vec3 tint[2];
const float R=.2,IN=1.-R,PITCH=1.02;
// 圆角方块和光线的交点（Inigo Quilez 的解析解）
float hitBox(vec3 ro,vec3 rd){
  vec3 m=1./rd,n=m*ro,k=abs(m),t1=-n-k,t2=-n+k;
  float tN=max(max(t1.x,t1.y),t1.z),tF=min(min(t2.x,t2.y),t2.z);
  if(tN>tF||tF<0.)return -1.;
  vec3 q=ro+tN*rd,s=sign(q);ro*=s;rd*=s;q*=s;q-=IN;q=max(q.xyz,q.yzx);
  if(min(min(q.x,q.y),q.z)<0.)return tN;
  vec3 oc=ro-IN,dd=rd*rd,oo=oc*oc,od=oc*rd;float t=1e20,r2=R*R;
  {float b=od.x+od.y+od.z,c=oo.x+oo.y+oo.z-r2,h=b*b-c;if(h>0.)t=-b-sqrt(h);}
  {float a=dd.y+dd.z,b=od.y+od.z,c=oo.y+oo.z-r2,h=b*b-a*c;if(h>0.){h=(-b-sqrt(h))/a;if(h>0.&&h<t&&abs(ro.x+rd.x*h)<IN)t=h;}}
  {float a=dd.z+dd.x,b=od.z+od.x,c=oo.z+oo.x-r2,h=b*b-a*c;if(h>0.){h=(-b-sqrt(h))/a;if(h>0.&&h<t&&abs(ro.y+rd.y*h)<IN)t=h;}}
  {float a=dd.x+dd.y,b=od.x+od.y,c=oo.x+oo.y-r2,h=b*b-a*c;if(h>0.){h=(-b-sqrt(h))/a;if(h>0.&&h<t&&abs(ro.z+rd.z*h)<IN)t=h;}}
  return t>1e19?-1.:t;
}
vec3 normalAt(vec3 p){return sign(p)*normalize(max(abs(p)-IN,0.)+1e-5);}
float softBox(vec2 p,vec2 size,float edge){vec2 d=smoothstep(size+edge,size-edge,abs(p));return d.x*d.y;}
// 摄影棚：头顶一块大柔光，左右各一条灯带，后面一条轮廓光，其余是黑的
vec3 studio(vec3 d){
  vec3 c=mix(vec3(.02,.024,.032),vec3(.20,.225,.27),smoothstep(-.6,1.,d.y));
  if(d.y>.04)c+=vec3(1.9,1.95,2.)*softBox(d.xz/d.y-vec2(-.62,.12),vec2(.52,.62),.16);
  if(d.x<-.04)c+=vec3(1.5,1.8,2.15)*softBox(d.yz/-d.x-vec2(.1,.15),vec2(.95,.2),.1);
  if(d.x>.04)c+=vec3(1.9,1.75,1.6)*softBox(d.yz/d.x-vec2(.1,-.1),vec2(.95,.16),.1);
  if(d.z<-.04)c+=vec3(1.5)*softBox(d.xy/-d.z-vec2(.1,-.35),vec2(1.2,.16),.1);
  // 桌面透上来的光，玻璃底部才有亮度
  if(d.y<-.04)c+=vec3(.62,.7,.82)*softBox(d.xz/-d.y-vec2(.25,-.2),vec2(.7,.5),.5);
  return c;
}
// 点数：1↔6、2↔5、3↔4 相对
float pips(vec3 p,float soft){
  vec3 a=abs(p);vec2 u;float v;
  if(a.z>a.x&&a.z>a.y){v=p.z>0.?1.:6.;u=p.xy;}else if(a.x>a.y){v=p.x>0.?3.:4.;u=p.zy;}else{v=p.y>0.?2.:5.;u=p.xz;}
  const float g=.46;float d=9.;
  if(mod(v,2.)>.5)d=length(u)-(v<1.5?.06:0.);
  if(v>1.5)d=min(d,min(length(u-g),length(u+g)));
  if(v>3.5)d=min(d,min(length(u-vec2(g,-g)),length(u+vec2(g,-g))));
  if(v>5.5)d=min(d,min(length(u-vec2(g,0.)),length(u+vec2(g,0.))));
  return 1.-smoothstep(.15-soft,.15+soft,d);
}
vec4 glass(vec3 ro,vec3 rd,float t,mat3 m,vec3 tone){
  vec3 lo=ro+rd*t,n=normalAt(lo);float facing=clamp(-dot(rd,n),0.,1.),f=.045+.955*pow(1.-facing,5.);
  vec3 into=refract(rd,n,1./1.46),k=1./into;vec3 far=-k*lo+abs(k)*.995;float len=min(min(far.x,far.y),far.z);
  vec3 q=lo+into*len,out2=normalAt(q);
  // 红绿蓝折射率差一点点，棱边会有很淡的色散
  vec3 through;
  for(int c=0;c<3;c++){
    float ior=c==0?1.43:c==1?1.46:1.49;vec3 d=refract(into,-out2,ior);if(dot(d,d)<.5)d=reflect(into,-out2);
    vec3 e=studio(m*d);if(c==0)through.r=e.r;else if(c==1)through.g=e.g;else through.b=e.b;
  }
  through*=exp(-len*(1.12-tone)*.42);
  float rim=pow(1.-facing,2.4);
  vec3 col=studio(m*reflect(rd,n))*f*1.8+through*(1.-f)*.8+tone*(rim*.26+pow(1.-facing,6.)*.5);
  col+=vec3(.09)*tone*pips(q,.05);
  float alpha=clamp(.16+rim*.3+max(max(col.r,col.g),col.b)*.75,0.,1.);
  // 正面的点数是嵌在玻璃里的白色圆点，始终看得清
  float dot1=pips(lo,.018);vec3 ink=vec3(.97)*(.86+.14*(m*n).y)+studio(m*reflect(rd,n))*f*.5;
  return mix(vec4(col,alpha),vec4(ink,1.),dot1);
}
vec4 ground(vec3 ro,vec3 rd){
  float t=-ro.y/rd.y;vec3 p=ro+rd*t;vec4 sum=vec4(0.);
  for(int i=0;i<2;i++){
    float h=max(0.,pos[i].y-1.);vec2 r=p.xz-pos[i].xz-vec2(.22,-.1)*(1.+h*.4);
    sum.a+=exp(-dot(r,r)/(1.25+h*.9))*.52/(1.+h*.7);
    vec2 c=r-vec2(.62,-.42);sum.rgb+=tint[i]*exp(-dot(c*vec2(1.,1.7),c*vec2(1.,1.7))/.34)*.17/(1.+h*1.6);
  }
  sum.a=min(.7,sum.a);return sum;
}
vec4 shade(vec2 xy){
  vec2 s=(xy/res-.5)*vec2(res.x/res.y,1.)*viewHeight;
  vec3 f=vec3(0.,-sin(PITCH),-cos(PITCH)),up=vec3(0.,cos(PITCH),-sin(PITCH)),target=vec3(0.,1.15,0.);
  vec3 ro=target-f*17.,rd=normalize(f*17.+vec3(1.,0.,0.)*s.x+up*s.y);
  float best=1e9;vec4 result=vec4(0.);bool found=false;
  for(int i=0;i<2;i++){
    mat3 m=rot[i];vec3 lo=(ro-pos[i])*m,ld=rd*m;float t=hitBox(lo,ld);
    if(t>0.&&t<best){best=t;found=true;result=glass(lo,ld,t,m,tint[i]);}
  }
  vec4 floorColor=ground(ro,rd);
  return found?result+floorColor*(1.-result.a):floorColor;
}
void main(){
  vec4 sum=shade(gl_FragCoord.xy+(samples>1.5?vec2(-.125,-.375):vec2(0.)));
  if(samples>1.5)sum=(sum+shade(gl_FragCoord.xy+vec2(.375,-.125))+shade(gl_FragCoord.xy+vec2(.125,.375))+shade(gl_FragCoord.xy+vec2(-.375,.125)))*.25;
  sum.rgb=min(sum.rgb,vec3(1.));sum.a=max(sum.a,max(max(sum.r,sum.g),sum.b));gl_FragColor=sum;
}`;
  // ---- 3×3 矩阵，按行存 ----
  const mul=(a,b)=>[0,1,2].flatMap(r=>[0,1,2].map(c=>a[r*3]*b[c]+a[r*3+1]*b[c+3]+a[r*3+2]*b[c+6]));
  function turn([x,y,z],angle){const l=Math.hypot(x,y,z),c=Math.cos(angle),s=Math.sin(angle),k=1-c;x/=l;y/=l;z/=l;return [c+x*x*k,x*y*k-z*s,x*z*k+y*s,y*x*k+z*s,c+y*y*k,y*z*k-x*s,z*x*k-y*s,z*y*k+x*s,c+z*z*k];}
  const Q=Math.PI/2,X=[1,0,0],Y=[0,1,0],Z=[0,0,1];
  // 把这个点数那一面转到正上方
  const FACE={1:turn(X,-Q),2:turn(X,0),3:turn(Z,Q),4:turn(Z,-Q),5:turn(X,2*Q),6:turn(X,Q)};
  const TINT=[.86,.95,1.04,1.04,.97,.9];
  // die：{value 点数, yaw 朝向, x, z 桌面位置, hop 离桌面多高, axis, angle 还要翻多少}
  function pose(die){
    const matrix=mul(turn(die.axis||Z,die.angle||0),mul(turn(Y,die.yaw||0),FACE[die.value]));
    // 歪着的时候重心要抬高，角才不会戳进桌面
    const rest=.8*(Math.abs(matrix[3])+Math.abs(matrix[4])+Math.abs(matrix[5]))+.2;
    return {matrix,center:[die.x,rest+(die.hop||0),die.z||0]};
  }

  function create(canvas){
    let gl=null,uniforms=null,samples=4,slow=0,last=0;
    function init(){
      gl=canvas.getContext('webgl',{alpha:true,premultipliedAlpha:true,antialias:false,depth:false,stencil:false,powerPreference:'high-performance'});
      if(!gl)return false;
      const program=gl.createProgram();
      for(const [type,source] of [[gl.VERTEX_SHADER,VERT],[gl.FRAGMENT_SHADER,FRAG]]){
        const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);
        if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)&&!gl.isContextLost())throw new Error('骰子着色器编译失败：'+gl.getShaderInfoLog(shader));
        gl.attachShader(program,shader);
      }
      gl.linkProgram(program);gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
      const corner=gl.getAttribLocation(program,'p');gl.enableVertexAttribArray(corner);gl.vertexAttribPointer(corner,2,gl.FLOAT,false,0,0);
      uniforms=Object.fromEntries(['res','viewHeight','samples','pos','rot','tint'].map(name=>[name,gl.getUniformLocation(program,name)]));
      return true;
    }
    let ok=false;try{ok=init();}catch(error){console.error(error);gl=null;}
    canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();ok=false;});
    canvas.addEventListener('webglcontextrestored',()=>{try{ok=init();}catch{ok=false;}canvas.dispatchEvent(new Event('dice-ready'));});
    function flat(dice,viewHeight){
      const ctx=canvas.getContext('2d');if(!ctx)return;
      const unit=canvas.height/viewHeight,spots={1:[[0,0]],2:[[-1,-1],[1,1]],3:[[-1,-1],[0,0],[1,1]],4:[[-1,-1],[1,1],[-1,1],[1,-1]],5:[[-1,-1],[1,1],[-1,1],[1,-1],[0,0]],6:[[-1,-1],[1,1],[-1,1],[1,-1],[-1,0],[1,0]]};
      ctx.clearRect(0,0,canvas.width,canvas.height);
      for(const die of dice){
        ctx.save();ctx.translate(canvas.width/2+die.x*unit,canvas.height*.56-(die.hop||0)*unit*.5);ctx.rotate((die.yaw||0)*.4+(die.angle||0));
        const s=unit*1.05;ctx.beginPath();ctx.roundRect(-s,-s,s*2,s*2,s*.36);ctx.fillStyle='#ffffff1f';ctx.fill();ctx.lineWidth=Math.max(1,s*.025);ctx.strokeStyle='#ffffff80';ctx.stroke();
        ctx.fillStyle='#f5f6f8';for(const [x,y] of spots[die.value]){ctx.beginPath();ctx.arc(x*s*.48,y*s*.48,s*.15,0,7);ctx.fill();}ctx.restore();
      }
    }
    return {
      resize(width,height){if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}},
      draw(dice,viewHeight){
        if(!gl)return flat(dice,viewHeight);if(!ok)return;
        // 显卡吃力（连续多帧超过 40 毫秒）就关掉 4 倍抗锯齿
        const time=performance.now();if(samples>1){slow=time-last>40&&time-last<400?slow+1:Math.max(0,slow-1);if(slow>18)samples=1;}last=time;
        const poses=dice.map(pose);gl.viewport(0,0,canvas.width,canvas.height);
        gl.uniform2f(uniforms.res,canvas.width,canvas.height);gl.uniform1f(uniforms.viewHeight,viewHeight);gl.uniform1f(uniforms.samples,samples);
        gl.uniform3fv(uniforms.pos,poses.flatMap(p=>p.center));
        // WebGL 按列存，这里转置一下
        gl.uniformMatrix3fv(uniforms.rot,false,poses.flatMap(({matrix:m})=>[m[0],m[3],m[6],m[1],m[4],m[7],m[2],m[5],m[8]]));
        gl.uniform3fv(uniforms.tint,TINT);gl.drawArrays(gl.TRIANGLES,0,3);
      }
    };
  }
  window.GridDice={create};
})();
