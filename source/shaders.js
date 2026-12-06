// All render passes share the vertex deformation, including the moon's depth map.
const ForestGLSL = (() => {
  const head = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
  // Store scene-linear radiance (including the sun and forward scattering)
  // in filterable RGBA8 targets, leaving alpha free for coverage/transmission.
  const radiometry = `
vec3 encodeLight(vec3 l){vec3 s=sqrt(max(l,vec3(0.)));return s/(1.+s);}
vec3 decodeLight(vec3 v){vec3 s=v/max(vec3(.001),1.-v);return s*s;}
`;
  const materialKind = `
#ifdef MATERIAL_KIND
const int uKind = MATERIAL_KIND;
#else
uniform int uKind;
#endif
`;
  const clipFar = 400,
    meshStart = 97,
    meshEnd = 145,
    atlasViews = 12,
    bakeDistance = 172,
    bakeEyeHeight = 1.7,
    treeTypes = Woodland.treeTypes;
  const math = `
float landHash(ivec2 p,uint seed){
 uint h=uint(p.x)*1597334677u ^ uint(p.y)*3812015801u ^ (seed+101u)*2798796415u;
 h=(h^(h>>16))*2246822519u;return float(h^(h>>13))*(1./4294967296.);
}
float field(vec2 p,uint seed){
 ivec2 i=ivec2(floor(p));vec2 f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(landHash(i,seed),landHash(i+ivec2(1,0),seed),f.x),
            mix(landHash(i+ivec2(0,1),seed),landHash(i+ivec2(1,1),seed),f.x),f.y);
}
float wetness(vec2 p){
 vec2 q=vec2(.013*p.x+.007*p.y,.013*p.y-.007*p.x)+vec2(.17,.21)*sin(p.yx*vec2(.032,.038));
 return .72*field(q,93u)+.28*field(vec2(.028*p.x-.013*p.y,.013*p.x+.028*p.y),42u);
}
float meadow(vec2 p){return smoothstep(.49,.73,wetness(p));}
float landHeight(vec2 p,float wet){
 float ridge=1.55*sin(dot(p,vec2(.054,-.061)))+1.28*cos(dot(p,vec2(.066,.037)))+.65*sin(dot(p,vec2(.084,.049)))+.51*sin(dot(p,vec2(-.036,.106)));
 return 4.4*(.48-wet)+ridge*(1.-.76*smoothstep(.49,.73,wet))+.19*sin(.21*p.x-.225*p.y)+.09*cos(.42*p.x+.23*p.y)
   +(.17-.075*smoothstep(.49,.73,wet))*(field(vec2(.39*p.x-.24*p.y,.39*p.y+.24*p.x),711u)-.5);
}
float terrain(vec2 p){return landHeight(p,wetness(p));}
float windPulse(vec2 p,float t){
 float front=.5+.5*sin(.143*p.x+.078*p.y-.94*t+.79*sin(.19*p.y-.32*t));
 return .13+.96*front*front+.16*(.5+.5*sin(.34*p.x-.26*p.y-1.47*t));
}
vec2 soilUV(vec2 p){
 return vec2(.461*p.x-.218*p.y,.218*p.x+.461*p.y)+.078*sin(vec2(.37*p.x+.21*p.y,.29*p.y-.42*p.x));
}
float gust(vec2 p,float t) {return .54*sin(dot(p,vec2(.135,.071))-t*.91)+.29*sin(dot(p,vec2(-.068,.217))-t*1.31+.9)+.17*sin(dot(p,vec2(.31,.13))-t*.64);}
vec2 rot(vec2 p,vec2 cs){return vec2(cs.x*p.x-cs.y*p.y,cs.y*p.x+cs.x*p.y);}
float stemLever(float h){return h*h/(1.+h/19.);}
vec2 crownBend(vec3 p,vec3 base,float seed,float t,float wind){
 float h=max(0.,p.y-base.y);
 float gustLoad=.52+.36*gust(base.xz,t-.24)+.12*sin(t*1.29+seed*6.28+h*.17);
 float lateral=gust(p.xz,t*.87+h*.034)*min(length(p.xz-base.xz),10.)*smoothstep(.4,4.,h);
 return wind*(vec2(1.,.33)*stemLever(h)*.00138*gustLoad+vec2(.77,-.26)*lateral*.021);
}

`;
  const skyView = `
uniform sampler2D uSkyView;
uniform vec3 uSkyArea;
float skyOpening(vec3 p,float hostHeight){
 vec2 uv=(p.xz-uSkyArea.xy)/uSkyArea.z;
 float edge=min(min(uv.x,uv.y),min(1.-uv.x,1.-uv.y));
 float floorSky=mix(.63,textureLod(uSkyView,uv,0.).r,smoothstep(.0,.06,edge));
 return mix(floorSky,1.,smoothstep(10.,58.,hostHeight));
}
`;
  // Heights are packed in two normalized bytes. Their weighted sum remains
  // linear across texels, including when the high byte carries.
  const floorField = `
uniform highp sampler2D uFloorField;
uniform vec3 uFloorArea;
vec2 floorUV(vec2 p){return (p-uFloorArea.xy)/uFloorArea.z+.5;}
float unpackFloor(vec2 rg){return dot(rg,vec2(256.,1.))*(16./257.)-8.;}
float floorHeight(vec2 p){
  vec2 uv=floorUV(p);
  if(all(lessThan(abs(uv-.5),vec2(.498))))return unpackFloor(textureLod(uFloorField,uv,0.).rg);
  return terrain(p);
}
`;
  const surveyFloor = head + math + `
in vec2 uv;out vec4 outColor;uniform vec3 uFloorArea;
void main(){
  vec2 p=uFloorArea.xy+(uv-.5)*uFloorArea.z;
  float wet=wetness(p),h=round((landHeight(p,wet)+8.)*(65535./16.));
  float bank=field(vec2(.084*p.x-.041*p.y,.084*p.y+.041*p.x),607u);
  float colony=.68*bank+.32*field(vec2(.32*p.x+.14*p.y,.32*p.y-.14*p.x),608u);
  outColor=vec4(floor(h/256.)/255.,mod(h,256.)/255.,wet,colony);
}`;
  const vertex =
    head +
    math +
    floorField +
    `
layout(location=0) in vec3 aP;
layout(location=1) in vec3 aN;
layout(location=2) in vec2 aUV;
layout(location=3) in vec2 aSurface;
layout(location=7) in vec3 aHinge;
layout(location=8) in vec3 aSpine;
layout(location=9) in vec3 aAcross;
layout(location=4) in vec4 aInstance;
layout(location=5) in vec4 aPose;
layout(location=6) in vec4 aExtra;
uniform mat4 uVP;
uniform vec3 uEye;
uniform float uTime,uWind;
${materialKind}

out vec3 vWorld,vN;
out float vWoodRadius;out vec3 vCollar;
out vec2 vUV;
out vec4 vInfo;flat out float vTransition,vMeshFade;
vec3 turnBlade(vec3 v,vec3 axis,float angle){
 float c=cos(angle);return v*c+cross(axis,v)*sin(angle)+axis*dot(axis,v)*(1.-c);
}
float petioleLoad(vec3 hinge,vec3 normal,float t,float phase){
 float u=uWind*(1.9+1.01*gust(hinge.xz,t));
 vec3 flow=u*vec3(1.,.15*sin(t*3.3+phase)+.08*sin(t*5.1+phase*.83),.32);
 float speed=dot(flow,normal);return speed*abs(speed);
}
void main(){
  vec3 p=aP*aInstance.w, n=aN;
  if(uKind==14){
    float cover=1.-aExtra.z;
    p.xz=mix(aHinge.xy*aInstance.w,p.xz,.28+.72*sqrt(cover));
    p.y*=cover;
    n.y*= (.28+.72*sqrt(cover))/max(cover,.001);
  }else if(uKind>=8)p*=1.-aExtra.z;
  vUV=aUV;
  if(uKind==4 || uKind==5) {
    p.xy=rot(p.xy,vec2(cos(aExtra.y),sin(aExtra.y))); n.xy=rot(n.xy,vec2(cos(aExtra.y),sin(aExtra.y)));
    p.yz=rot(p.yz,vec2(cos(aExtra.x),sin(aExtra.x))); n.yz=rot(n.yz,vec2(cos(aExtra.x),sin(aExtra.x)));
  }
  p.xz=rot(p.xz,aPose.xy); n.xz=rot(n.xz,aPose.xy);
  p+=aInstance.xyz;
  if(uKind==2){
    p.xz=aP.xz+uEye.xz;p.y=floorHeight(p.xz);
    n=normalize(vec3(floorHeight(p.xz-vec2(.18,0))-floorHeight(p.xz+vec2(.18,0)),.36,floorHeight(p.xz-vec2(0,.18))-floorHeight(p.xz+vec2(0,.18))));
  }else if(uKind==11||uKind==12||uKind==15||uKind==16){p.y+=floorHeight(p.xz)-aInstance.y;
  }else if(uKind==0||uKind==1||uKind==13||uKind==-3){
    if(aSurface.x<0.)p.y+=(terrain(p.xz)-terrain(aInstance.xz))*clamp(-aSurface.x-.65,0.,1.);
    if(uKind==13){
      vec3 hinge=aHinge*aInstance.w;hinge.xz=rot(hinge.xz,aPose.xy);hinge+=aInstance.xyz;
      vec3 arm=p-hinge;
      float phase=dot(hinge,vec3(1.73,.67,1.21))+aPose.z*7.;
      vec3 axis=aAcross,spine=aSpine;axis.xz=rot(axis.xz,aPose.xy);spine.xz=rot(spine.xz,aPose.xy);
      vec3 face=cross(axis,spine);
      // A short low-pass response approximates the damped elastic petiole.
      float load=.22*petioleLoad(hinge,face,uTime,phase)+.51*petioleLoad(hinge,face,uTime-.11,phase)+.27*petioleLoad(hinge,face,uTime-.28,phase);
      float angle=.64*tanh(.19*load),twist=.16*tanh(load*.36)*sin(phase+uTime*2.7);
      arm=turnBlade(turnBlade(arm,spine,twist),axis,angle);
      n=turnBlade(turnBlade(n,spine,twist),axis,angle);
      hinge.xz+=crownBend(hinge,aInstance.xyz,aPose.z,uTime,uWind);
      p=hinge+arm;
    }else{
      vec2 motion=crownBend(p,aInstance.xyz,aPose.z,uTime,uWind);
      p.xz+=motion;
      n.xz-=motion*n.y*2./max(1.,p.y-aInstance.y);
    }
  }else if(uKind==14){
    vec2 root=aInstance.xz+rot(aHinge.xy*aInstance.w,aPose.xy);
    float h=p.y-aInstance.y;
    float breeze=.21+.68*windPulse(p.xz,uTime)+.07*sin(uTime*2.7+p.x*3.1);
    vec2 bend=vec2(1.,.31)*uWind*breeze*h*h*.76;
    p.xz+=bend;p.y+=unpackFloor(textureLod(uFloorField,floorUV(root),0.).rg)-aInstance.y-.009;
    // Inverse transpose of the height-dependent horizontal shear.
    n.y-=dot(n.xz,bend)*2./max(.001,abs(h))*sign(h);
  }else if(uKind==8||uKind==9||uKind==10||uKind==17||uKind==18){
    vec3 arm=p-aInstance.xyz;
    float h=max(arm.y,0.),wave=gust(aInstance.xz,uTime-.14);
    float flex=smoothstep(0.,uKind==8?.40:.72,h);
    float angle=uWind*flex*((uKind==8?.26*(.24+.84*windPulse(aInstance.xz,uTime-.14)):.115*(.78+.62*wave))+.026*sin(uTime*3.+dot(p.xz,vec2(.4,.7))));
    vec2 cs=vec2(cos(angle),-sin(angle));
    arm.xy=rot(arm.xy,cs);n.xy=rot(n.xy,cs);p=aInstance.xyz+arm;
  }
  vWoodRadius=uKind==1||uKind==18?aSurface.x:aSurface.x*aInstance.w;vCollar=aHinge;
  vTransition=aExtra.w;vMeshFade=aExtra.x;vWorld=p;vN=normalize(n);vInfo=vec4(aSurface.y,aPose.z,aPose.w,p.y-aInstance.y);
  gl_Position=uVP*vec4(p,1);
}`;
  const shadowFns = `
uniform highp sampler2DShadow uShadow;
uniform mat4 uLightVP;
uniform float uShadowTexel;
uniform float uShadowDepthScale;
uniform vec3 uShadowOffset;
vec3 lightUV(vec3 p){return (uLightVP*vec4(p,1.)).xyz*.5+.5;}
float shadowAt(vec3 p, float bias, float spread) {
  bias*=uShadowDepthScale;
  vec3 q=lightUV(p)+uShadowOffset;vec2 edge=min(q.xy,1.-q.xy);
  float blend=smoothstep(.004,.055,min(edge.x,edge.y));
  if(blend<=0. || q.z>=1. || q.z<=0.)return .72;
  float r=uShadowTexel*spread;
  float s=texture(uShadow,vec3(q.xy+vec2(-.73,-.44)*r,q.z-bias))+
          texture(uShadow,vec3(q.xy+vec2(.52,-.80)*r,q.z-bias))+
          texture(uShadow,vec3(q.xy+vec2(.76,.53)*r,q.z-bias))+
          texture(uShadow,vec3(q.xy+vec2(-.52,.82)*r,q.z-bias));
  return mix(.72,s*.25,blend);
}`;
  // Each channel stores light transmission to a different height. Averaging transmittance
  // before sampling in the fog integrates the subpixel gaps between windblown leaves.
  const transmission =
    head +
    `
uniform sampler2D uMap;
${materialKind}
uniform float uBaseY;
in vec2 vUV;in vec3 vWorld;in vec4 vInfo;flat in float vTransition;out vec4 outColor;
void main(){
  float opacity=(1.-vTransition)*(uKind==0?.96:uKind==13?.80:.62*texture(uMap,vUV).a);
  if(uKind==-3)opacity=clamp(vInfo.x,.23,.92);
  vec4 planes=uBaseY+vec4(-3.,3.,16.,42.);
  outColor=1.-opacity*smoothstep(planes+.12,planes+1.05,vec4(vWorld.y));
}`;
  const canopyFns = `
uniform highp sampler2D uCanopy,uWideCanopy;
uniform float uBaseY;
float canopyAt(vec3 q,float y,float lod){
  vec2 border=min(q.xy,1.-q.xy);
  float inside=smoothstep(.008,.075,min(border.x,border.y));
  vec2 outer=(q.xy-.5)*(34./180.)+.5;
  vec2 eb=min(outer,1.-outer);
  vec4 broad=mix(vec4(.42),textureLod(uWideCanopy,outer,max(0.,lod-2.6)),smoothstep(.0,.07,min(eb.x,eb.y)));
  vec4 tr=mix(broad,textureLod(uCanopy,clamp(q.xy,0.,1.),lod),inside);
  float h=y-uBaseY;
  float v=mix(tr.r,tr.g,smoothstep(-3.,3.,h));
  v=mix(v,tr.b,smoothstep(3.,16.,h));
  v=mix(v,tr.a,smoothstep(16.,42.,h));
  v=mix(v,1.,smoothstep(42.,84.,h));
  return v;
}`;
  // Use complementary coverage for the outgoing and incoming meshes in each pass.
  const meshFade = `
bool skipMeshSample(float fade){
  float rank=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
  return fade>0.?rank<fade:rank>=-fade;
}
`;
  const shadow =
    head +
    meshFade +
    `
${materialKind}
uniform sampler2D uMap;
in vec2 vUV;flat in float vMeshFade;
void main(){
  if((uKind==8||uKind==9||uKind==11||uKind==18) && vMeshFade!=0. && skipMeshSample(vMeshFade))discard;
  if(uKind==1 && texture(uMap,vUV).a<.34)discard;
}
`;
  const surface =
    head +
    meshFade +
    radiometry +
    math +
    floorField +
    skyView +
    shadowFns +
    canopyFns +
    `
uniform sampler2D uMap,uNormal,uOther,uRoots,uSoil,uVelvet,uMould,uHerbs,uNeedleBed;
uniform vec3 uRootArea,uHerbArea;
uniform vec3 uEye,uLight,uDirect,uSky,uHorizon;
uniform float uDay,uLowSun,uBakeInvWidth;
${materialKind}
#ifdef MATERIAL_KIND
const int uBake = 0;
#else
uniform int uBake;
#endif
in vec3 vWorld,vN;in float vWoodRadius;in vec3 vCollar;in vec2 vUV;in vec4 vInfo;flat in float vTransition,vMeshFade;
layout(location=0) out vec4 outColor; layout(location=1) out vec4 bakedNormal;
vec3 bump(vec3 n,vec2 uv,vec3 tn,float strength){
  vec3 dx=dFdx(vWorld),dy=dFdy(vWorld);vec2 ux=dFdx(uv),uy=dFdy(uv);
  vec3 a=cross(dy,n),b=cross(n,dx);vec3 t=a*ux.x+b*uy.x,v=a*ux.y+b*uy.y;
  float inv=inversesqrt(max(max(dot(t,t),dot(v,v)),1e-12));
  return normalize(n+(t*tn.x+v*tn.y)*inv*strength);
}
void main(){
  if((uKind==0||uKind==1||uKind==8||uKind==9||uKind==11||uKind==18)&&vMeshFade!=0. && skipMeshSample(vMeshFade))discard;
  vec3 n=normalize(vN),albedo;float alpha=1.,crown=1.,specular=.0,leafTransmission=1.;
  vec2 floorPos= floorUV(vWorld.xz);
  bool surveyed=all(lessThan(abs(floorPos-.5),vec2(.498)));
  vec4 site=textureLod(uFloorField,floorPos,0.);
  bool dry=uKind==4||uKind==5,grass=uKind==8||uKind==14;
  bool leaf=uKind==17||uKind==18||uKind==1||uKind==9||uKind==10||uKind==13||dry||grass;
  float needleSky=uKind==1 && vWoodRadius>=2. ? clamp(vWoodRadius-2.,0.,1.) : 1.;
  if(leaf) {
    float variety=floor(4.*fract(vInfo.x*8.79+vInfo.y*3.91));
    vec2 herbUV=vec2((variety+clamp(vUV.x,.004,.996))*.25,clamp(vUV.y,.001,.999));
    vec4 tex=texture(uMap,grass?herbUV:vUV);
    if(uKind==1){
      float edge=max(.095,.72*fwidth(tex.a));
      alpha=smoothstep(.30-edge,.30+edge,tex.a);
      if(vWoodRadius>=2.){
        float footprint=max(length(dFdx(vUV)),length(dFdy(vUV)))*1024.;
        alpha=mix(alpha,clamp(tex.a*1.52,0.,1.),smoothstep(2.,12.,footprint)*.78);
      }
      if(alpha<.022)discard;
      if(uBake==1){if(tex.a<.30)discard;alpha=1.;}
    }
    albedo=pow(max(tex.rgb,.005),vec3(1.79))*vInfo.x*vInfo.z;
    if(!gl_FrontFacing)n=-n;
    if((uKind==17||uKind==18||uKind==9||uKind==13||dry)&&uBake==0 && distance(uEye,vWorld)<3.){
      vec2 du=vec2(1./256.,0.),dv=vec2(0.,1./512.);
      vec2 rib=vec2(texture(uMap,vUV-du).a-texture(uMap,vUV+du).a,texture(uMap,vUV-dv).a-texture(uMap,vUV+dv).a);
      n=bump(n,vUV,vec3(rib,1.),1.55);
    }
    if(uKind==10){albedo=vec3(.074,.090,.037)*vInfo.z;crown=.85;specular=.013;}else if(dry){
      float bleached=smoothstep(.56,.97,vInfo.y);
      albedo=mix(albedo,vec3(dot(albedo,vec3(.29,.55,.16)))*vec3(1.19,1.02,.80),.46);
      albedo*=mix(vec3(.64,.59,.53),vec3(1.18,1.12,1.04),vInfo.y);
      albedo=mix(albedo,vec3(dot(albedo,vec3(.37,.48,.15)))*vec3(1.33,1.15,.82),bleached*.67);
      float stain=smoothstep(.35,.9,sin(vUV.y*12.+vInfo.y*39.+sin(vUV.x*9.))*cos(vUV.x*7.+vInfo.y*23.));
      albedo*=mix(vec3(1.),vec3(.76,.67,.63),stain);
      if(!gl_FrontFacing)albedo=mix(albedo,vec3(dot(albedo,vec3(.32,.54,.14)))*vec3(1.16,1.09,.92),.44);
      crown=.74+.26*smoothstep(.0,.065,vInfo.w);specular=.011;
    }else if(grass){
      float t=clamp(vUV.y,0.,1.),u=abs(vUV.x*2.-1.);
      float rib=exp(-18.*u),age=smoothstep(1.08,1.19,vInfo.x);
      float scar=tex.g*(.18+.82*smoothstep(.46,1.,u));
      if(distance(uEye,vWorld)<5.)n=bump(n,vUV,vec3(2.*tex.b-1.,0.,1.),.63);
      vec3 green=mix(vec3(.036,.072,.021),vec3(.108,.206,.046),smoothstep(.03,.83,t));
      green*=vec3(.86+.17*vInfo.y,.88+.14*vInfo.x,.91+.14*vInfo.y);
      float tip=smoothstep(.77,.998,t)*smoothstep(.73,1.02,vInfo.x);
      albedo=mix(green,vec3(.215,.157,.063)*(.73+.34*t),max(age,max(.72*tip,.62*scar)));
      albedo*=vInfo.z*(.63+.63*tex.r+.12*rib+.04*u);
      crown=.44+.56*smoothstep(.02,.73,t);specular=.012+.028*t*t;
    }else{
      albedo=mix(albedo,vec3(dot(albedo,vec3(.25,.6,.15))),.25)*vec3(.84,.99,.85);
      crown=uKind==1||vInfo.w>2.?mix(.60,1.,smoothstep(4.,19.,vInfo.w)):.83;
      albedo*=uKind==9?.84:.71;specular=uKind==9?.021:.010;
      if(uKind==9 || uKind==13 || uKind==17 || uKind==18){
        // The vein network carries more tissue than the translucent lamina between it.
        leafTransmission=clamp(1.45-1.32*tex.a,.52,1.27);
        float maturity=smoothstep(.68,1.08,vInfo.x);
        albedo*=mix(vec3(1.11,1.04,.84),vec3(.90,1.,.99),maturity);
        if(!gl_FrontFacing) albedo=mix(albedo,vec3(dot(albedo,vec3(.22,.63,.15)))*vec3(.99,1.08,.91),.29);
      }
      if(uKind==18){
        float aged=smoothstep(.23,.65,vWoodRadius+.12*tex.a);
        vec3 russet=dot(albedo,vec3(.24,.60,.16))*vec3(1.45,.91,.50);
        albedo=mix(albedo,russet,aged);
        crown=mix(.53,1.,smoothstep(.025,.57,vInfo.w));
        specular=mix(.033,.010,aged);
      }
      if(uKind==1){
        crown*=.24+.76*sqrt(needleSky);
        albedo*=mix(vec3(.70,.85,.93),vec3(1.09,1.06,.91),needleSky);
        n=bump(n,vUV,texture(uNormal,vUV).xyz*2.-1.,vWoodRadius>=2.?.88:1.15);
      }
    }
  }else if(uKind==16){
    vec2 uv=vWorld.xz*.91+vWorld.y*vec2(.31,.47);
    vec3 mineral=texture(uMap,uv).rgb, velvet=texture(uVelvet,uv*3.3).rgb;
    float seam=abs(texture(uSoil,uv*1.8).g-.39);
    float grain=.43*mineral.r+.34*mineral.g+.23*texture(uMap,uv*3.7).b;
    float moss=smoothstep(.57,.94,n.y+.67*(velvet.g-.35)+.19*sin(3.*uv.x+2.4*uv.y));
    albedo=mix(vec3(.071,.081,.086)*(.46+1.45*grain)*(.77+.23*smoothstep(.007,.061,seam)),
      pow(velvet,vec3(1.87))*vec3(.82,.97,.72),moss*.91);
    n=bump(n,uv,texture(uNormal,uv).rgb*2.-1.,.34);
    crown=.63+.37*max(0.,n.y);specular=mix(.062,.012,moss);
  }else if(uKind==0||uKind==12||uKind==15){
    bool birch=vInfo.x<0. && uKind!=15;
    vec2 barkPhase=vec2(.713,.437)*vInfo.y;
    vec2 barkUV=vUV+barkPhase;
    float collar=uKind==0?vCollar.z:0.;
    float fissure=1.;
    if(!birch&&uBake==0&&uKind==0&&collar<.99&&distance(uEye,vWorld)<15.){
      vec3 dx=dFdx(vWorld),dy=dFdy(vWorld),a=cross(dy,n),b=cross(n,dx);
      vec2 ux=dFdx(vUV),uy=dFdy(vUV);
      float area=dot(dx,a),recip=abs(area)>1e-10?1./area:0.;
      vec3 du=(a*ux.x+b*uy.x)*recip,dv=(a*ux.y+b*uy.y)*recip;
      vec3 view=normalize(uEye-vWorld);
      vec2 slide=.022*vec2(dot(view,du),dot(view,dv))/max(abs(dot(n,view)),.20);
      float layer=1.;
      for(int k=0;k<7;k++){if(layer<=textureGrad(uNormal,barkUV,ux,uy).a)break;barkUV-=slide/7.;layer-=1./7.;}
      float h=textureGrad(uNormal,barkUV,ux,uy).a;
      vec2 lightUV=.017*vec2(dot(uLight,du),dot(uLight,dv))/max(.25,abs(dot(uLight,n)));
      float ridge=max(textureGrad(uNormal,barkUV+lightUV*.42,ux,uy).a-.07,textureGrad(uNormal,barkUV+lightUV,ux,uy).a-.17);
      fissure=(.69+.31*smoothstep(.18,.64,h))*(1.-.36*smoothstep(.015,.29,ridge-h));
    }
    vec3 a=texture(uMap,barkUV).rgb,b=texture(uOther,barkUV+vInfo.y).rgb;
    if(collar>0.){
      a=mix(a,texture(uMap,vCollar.xy+barkPhase).rgb,collar);
      b=mix(b,texture(uOther,vCollar.xy+barkPhase+vInfo.y).rgb,collar);
      fissure=mix(fissure,1.,collar);
    }
    albedo=pow(birch?mix(b,a,.085):a,vec3(1.76))*abs(vInfo.x)*vInfo.z*fissure;
    if(birch){
      float weather=texture(uMap,vWorld.xz*.35+.07*vWorld.y).r;
      float cork=1.-smoothstep(.28,1.52,vInfo.w+.59*(weather-.38)+.16*sin(vUV.x*11.));
      vec3 weights=pow(abs(n),vec3(4.));weights/=max(.001,weights.x+weights.y+weights.z);
      vec3 base=texture(uMap,vWorld.zy*vec2(.67,.57)).rgb*weights.x+
                texture(uMap,vWorld.xz*.73).rgb*weights.y+
                texture(uMap,vWorld.xy*vec2(.67,.57)).rgb*weights.z;
      albedo=mix(albedo,pow(base*vec3(1.14,1.06,.89),vec3(1.73))*vInfo.z,cork*.94);
      vec2 off=vec2(1./1024.,0.),uv=barkUV+vInfo.y;
      float x=texture(uOther,uv-off).a-texture(uOther,uv+off).a;
      float y=texture(uOther,uv-off.yx).a-texture(uOther,uv+off.yx).a;
      n=bump(n,barkUV,vec3(x,y,1.),1.7);
    }else n=bump(n,barkUV,texture(uNormal,barkUV).rgb*2.-1.,1.04);
    if(uKind==0 && !birch && uBake==0 && distance(uEye,vWorld)<6.){
      vec2 fineUV=barkUV*vec2(12.7,11.3)+vec2(.16,.32);
      vec4 fibre=texture(uNormal,fineUV);
      n=bump(n,fineUV,fibre.rgb*2.-1.,.32);
      albedo*=.75+.46*fibre.a+.14*texture(uMap,fineUV).r;
    }
    if(collar>0.){
      vec3 seamN=birch?normalize(vN):bump(normalize(vN),vCollar.xy,texture(uNormal,vCollar.xy+barkPhase).rgb*2.-1.,1.);
      n=normalize(mix(n,seamN,collar));
    }
    if(uKind==0 && vWoodRadius>0.){
      float young=1.-smoothstep(.018,birch?.14:.095,vWoodRadius);
      vec3 smoothBark=birch?vec3(.091,.054,.035):vec3(.086,.074,.049);
      albedo=mix(albedo,smoothBark*(.64+.72*a.r)*vInfo.z,young);
      n=normalize(mix(n,normalize(vN),.80*young));
    }
    if(uKind==15){
      float moss=smoothstep(.31,.78,n.y+.52*(a.g-.31)+.18*sin(vWorld.x*2.8+vWorld.z*4.6));
      albedo=mix(albedo,vec3(.051,.076,.029)*(.64+.54*a.r),moss*.88);
      if(vInfo.x<0.)albedo=vec3(.14,.083,.045)*(.49+.86*a.r)*abs(vInfo.x);
    }
    if(uKind==12)albedo=mix(albedo,vec3(.19,.125,.070),.30+.22*vInfo.y);
    float foot=1.-smoothstep(.20,2.1,vInfo.w+.36*sin(vWorld.x*7.+vWorld.z*5.));
    float damp=foot*(.42+.42*sin(vWorld.z*1.9+sin(vWorld.x*2.5))+.16*sin(vWorld.y*6.));
    albedo=mix(albedo,vec3(.061,.081,.035)*(.50+a.g*1.40),clamp(damp,0.,.82));
    if(uKind==0 && !birch && vInfo.w<5.){
      // Damp pockets follow the wood around the bole. A planar projection
      // collapses into stripes when a broad root turns parallel to its plane.
      vec3 fleece=texture(uVelvet,vec2(vUV.x*3.,vWorld.y*1.19)+.12*sin(vUV.yx*3.)).rgb;
      float barkMoisture=field(vWorld.xz*.83+vec2(.27,-.64)*vInfo.w,113u);
      float bed=1.-smoothstep(.35,3.7,vInfo.w+1.35*(.5-barkMoisture));
      float sheltered=smoothstep(.10,.74,barkMoisture+.23*n.y-.15*n.x+.22*(fleece.g-.40));
      float bryophytes=bed*sheltered*(.23+.45*max(0.,n.y));
      albedo=mix(albedo,pow(fleece,vec3(1.85))*vec3(.65,.76,.48),bryophytes);
    }
    if(uBake==0 && uKind==0 && vInfo.w<.9){
      vec2 p=vWorld.xz;
      vec3 grit=texture(uSoil,soilUV(p)).rgb;
      float above=vWorld.y-terrain(p);
      float soil=(1.-smoothstep(.012,.09,above+.08*(grit.g-.33)))*smoothstep(.06,.71,n.y);
      albedo=mix(albedo,pow(grit,vec3(1.90))*vec3(.80,.86,.71),soil*.89);
    }
    crown=mix(.78,1.,smoothstep(.1,3.7,vInfo.w));specular=.045;
  }else{
    vec2 p=vWorld.xz;
    vec2 baseUV=soilUV(p),uv=baseUV,ux=dFdx(baseUV),uy=dFdy(baseUV);
    vec3 lookDir=normalize(uEye-vWorld);
    if(distance(vWorld,uEye)<12.){
      vec2 ray=lookDir.xz/max(lookDir.y,.23);
      vec2 advance=soilUV(p+ray*.021/8.)-baseUV;
      float gap=1.-textureGrad(uNormal,uv,ux,uy).a;
      for(int j=1;j<=8;j++){
        vec2 next=uv-advance;
        float below=1.-float(j)/8.-textureGrad(uNormal,next,ux,uy).a;
        if(below<=0.){uv=mix(uv,next,gap/max(.00001,gap-below));break;}
        uv=next;gap=below;
      }
    }
    vec2 uv2=rot(p,vec2(.80,.60))*.28+vec2(.16,-.19)*sin(p.yx*.34);
    float patchMix=.5+.25*sin(dot(p,vec2(.73,.37))+.9*sin(p.x*.91))+.24*cos(dot(p,vec2(-.32,.91)));
    vec3 soil=textureGrad(uMap,uv,ux,uy).rgb, humus=texture(uMap,uv2).rgb;
    albedo=pow(mix(soil,humus,.16+.18*patchMix),vec3(1.90));
    float soilMoist=surveyed?site.b:wetness(p);
    float colony=surveyed?site.a:.68*field(vec2(.084*p.x-.041*p.y,.084*p.y+.041*p.x),607u)
                                  +.32*field(vec2(.32*p.x+.14*p.y,.32*p.y-.14*p.x),608u);
    float skyGap=skyOpening(vWorld,0.);
    float sward=smoothstep(.49,.73,soilMoist);
    float pocket=field(vec2(.82*p.x+.34*p.y,.82*p.y-.34*p.x),712u);
    float mossHabitat=.36*soilMoist+.49*colony+.26*(1.-skyGap)+.12*humus.g
                     -.12*sward+.32*(pocket-.5)-.12*(1.-n.y);
    vec2 mossUV=vec2(2.65*p.x-.96*p.y,.96*p.x+2.65*p.y)+.14*sin(.71*p.yx);
    vec4 mossTissue=texture(uVelvet,mossUV);
    albedo*=mix(vec3(.73,.56,.42),vec3(.89,.69,.53),patchMix);
    // Exposed leaf mould on banks, living moss in sheltered pockets. The
    // two materials meet at ragged edges set by their actual surface relief.
    vec2 litterUV=vec2(.38*p.x+.19*p.y,.38*p.y-.19*p.x)+.13*sin(vec2(.37*p.y+.29*p.x,.41*p.x-.31*p.y));
    litterUV+=.63*(uv-baseUV);
    float hardwood=textureLod(uSkyView,(p-uSkyArea.xy)/uSkyArea.z,0.).g;
    vec4 leaves=texture(uMould,litterUV),needles=texture(uNeedleBed,.71*litterUV.yx);
    float leafLayer=.39+.61*smoothstep(.12,.73,hardwood+.40*(pocket-.5));
    float fragments=leafLayer*smoothstep(.08,.53,leaves.a)*(.98-.24*sward);
    vec3 leafPigment=leaves.rgb/max(.34,smoothstep(0.,.38,leaves.a));
    albedo=mix(albedo,pow(max(leafPigment,.001),vec3(1.86))*vec3(.94,.85,.73),fragments);
    float shoots=(1.-.76*hardwood)*smoothstep(.07,.48,needles.a);
    vec3 needlePigment=needles.rgb/max(.30,smoothstep(0.,.38,needles.a));
    albedo=mix(albedo,pow(max(needlePigment,.001),vec3(1.85))*vec3(.94,.81,.70),shoots);
    float mossCover=.86*smoothstep(.56,.82,mossHabitat+.18*(mossTissue.a-.55));
    vec3 mossColour=pow(mossTissue.rgb,vec3(1.90))*vec3(.66,.74,.60);
    albedo=mix(albedo,mossColour,mossCover);
    vec4 relief=textureGrad(uNormal,uv,ux,uy);
    n=bump(n,baseUV,relief.rgb*2.-1.,.62*(1.-.8*mossCover));
    // Differentiate the filtered height of the composite surface in metres.
    // This also shades boundaries where moss grows through the litter.
    float tissue=mix(.0048*leaves.a*leafLayer+.0037*needles.a*(1.-.76*hardwood),.0026*mossTissue.a,mossCover);
    vec3 ax=cross(dFdy(vWorld),n),az=cross(n,dFdx(vWorld));
    float det=dot(dFdx(vWorld),ax);
    vec3 tilt=dFdx(tissue)*ax+dFdy(tissue)*az;
    n=normalize(n-sign(det)*tilt/max(abs(det),.000001));
    if(distance(uEye,vWorld)<11.){
      vec2 reach=(soilUV(p+.016*uLight.xz/max(.13,uLight.y))-baseUV);
      float blocker=max(textureGrad(uNormal,uv+.46*reach,ux,uy).a-.09,textureGrad(uNormal,uv+reach,ux,uy).a-.18);
      float occlusion=smoothstep(.015,.30,blocker-relief.a);
      albedo*=1.-.37*occlusion;
    }
    vec2 local=(p-uRootArea.xy)/uRootArea.z;
    vec2 fromEye=abs(p-uEye.xz);
    float metres=max(fromEye.x,fromEye.y);
    float contact=texture(uRoots,local+.5).r*(1.-smoothstep(40.42,46.53,metres));
    vec2 herbLocal=(p-uHerbArea.xy)/uHerbArea.z;
    float stems=texture(uHerbs,herbLocal+.5).r*
                (1.-smoothstep(12.96,17.82,metres));
    crown=(1.-.77*contact)*(1.-.48*stems);
    albedo=mix(albedo,vec3(dot(albedo,vec3(.27,.56,.17))),.28)*(1.-.29*contact);
    vec2 matUV=uv*1.32+vec2(.17,-.15)*sin(p.yx*.47);
    vec4 mat=texture(uOther,matUV);
    float cover=mat.a*(.21+.73*sward)*(.61+.39*patchMix);
    float age=smoothstep(.23,.77,mat.r/max(.08,mat.a));
    vec3 fibres=mix(vec3(.052,.096,.029),vec3(.183,.128,.060),age)*(.31+1.05*mat.g);
    albedo=mix(albedo,fibres,cover)*(1.-.17*stems);
    if(distance(uEye,vWorld)<16.){
      vec2 du=vec2(.0024,0.);
      vec2 slope=vec2(texture(uOther,matUV+du).b,texture(uOther,matUV+du.yx).b)-mat.bb;
      n=bump(n,matUV,vec3(-slope,1.),1.35*cover);
    }
    specular=mix(.022,.010,sward);
    if(uKind==11){
      vec4 moss=mossTissue;
      float shoots=smoothstep(.79,1.02,vInfo.x+.16*(moss.a-.48)+.12*(humus.g-.34));
      albedo=mix(albedo,mossColour*(.91+.18*moss.a)*vInfo.z,shoots);
      crown*=1.-.15*shoots*(1.-moss.a);
    }
  }
  if(uBake==1){
    outColor=vec4(sqrt(clamp(albedo,0.,1.)),1.);
    vec2 toward=normalize(uEye.xz),right=vec2(toward.y,-toward.x);
    vec3 facing=vec3(dot(n.xz,right),n.y,dot(n.xz,toward));
    // Equal-area encoding around the incident viewing direction leaves one
    // channel for the signed depth of the very same visible branch or needle.
    vec2 normal=facing.xy*inversesqrt(max(.0001,2.+2.*facing.z));
    bakedNormal=vec4(.5+.5*normal,.5+dot(vWorld.xz,toward)*uBakeInvWidth,clamp(crown,0.,1.)); return;
  }
  bakedNormal=vec4(0.);
  float opening=skyOpening(vWorld,vInfo.w);
  float nl=dot(n,uLight);
  float visibility=shadowAt(vWorld+normalize(vN)*.012,.00027+.00042*(1.-abs(nl)),2.1);
  vec3 lightPoint=lightUV(vWorld);
  float skylight=.61*canopyAt(lightPoint,vWorld.y+.4,1.75)+.39*canopyAt(lightPoint,vWorld.y+.4,.75);
  visibility*=skylight*(.28+.72*sqrt(needleSky));
  float sky=.45+.55*(.5+.5*n.y);
  float lit=smoothstep(.005,.35,dot(uDirect,vec3(.213,.715,.072)));
  vec3 ambient=uSky*(.55+.45*sky)*crown*(.57+.43*mix(opening,skylight,lit));
  ambient+=uSky*vec3(.10,.064,.026)*max(-n.y,0.);
  float bedHeight=surveyed?unpackFloor(site.rg):terrain(vWorld.xz);
  float herb=1.-smoothstep(.7,2.6,vWorld.y-bedHeight);
  float bank=(1.-skylight)*(.4+.6*(surveyed?smoothstep(.49,.73,site.b):meadow(vWorld.xz)));
  ambient*=1.-.22*herb*bank;
  ambient*=mix(.68,1.,sqrt(opening));
  if(uLowSun>.001){
    // Diffuse interreflection from neighbouring sunlit foliage and litter.
    // A wide footprint catches nearby gaps even when this point is in umbra.
    float gaps=canopyAt(lightPoint,vWorld.y+2.,5.1)*.44;
    gaps+=canopyAt(lightUV(vWorld+vec3(4.,1.,-3.)),vWorld.y+1.,4.8)*.28;
    gaps+=canopyAt(lightUV(vWorld+vec3(-4.,2.,3.)),vWorld.y+2.,4.8)*.28;
    vec3 overhead=vWorld+vec3(0.,17.,0.);
    float litBoughs=canopyAt(lightUV(overhead),overhead.y,5.6);
    float bounce=sqrt(gaps)*(.38+.62*opening)+.35*sqrt(litBoughs)*(1.-.65*opening);
    bounce*=.45+.55*clamp(.5+.5*dot(n,uLight)+.38*n.y,0.,1.);
    ambient+=uLowSun*uDirect*vec3(.215,.195,.103)*bounce*crown;
  }
  vec3 direct=uDirect*visibility*mix(1.,.58+.40*uLowSun,uDay);
  float incidence=leaf?(dry?.15:.21)*abs(nl)+.55*max(nl,0.)+.060:max(nl,0.);
  vec3 col=albedo*(ambient + direct*incidence);
  vec3 view=normalize(uEye-vWorld),halfway=normalize(view+uLight);
  float glint=pow(max(dot(n,halfway),0.),leaf?28.:19.)*specular;
  col+=direct*glint*(.45+.55*max(nl,0.));
  if(uKind==0 && uBake==0){
    float rim=pow(1.-abs(dot(n,view)),4.6)*smoothstep(-.23,.49,nl);
    col+=uSky*.69*rim*(.16+.84*skylight)*(.43+.57*visibility);
  }
  if(leaf){
    float through=pow(max(dot(-view,uLight),0.),4.);
    float laminaTransmission=dry?.09:(.075+.36*through);
    col+=albedo*direct*laminaTransmission*leafTransmission*max(-nl,0.)*vec3(.84,1.13,.64);
    if(uKind==1 && vWoodRadius>=2.){
      float rim=pow(1.-abs(dot(n,view)),2.)*(.18+.82*through);
      col+=direct*albedo*sqrt(needleSky)*(.56*rim+.16*max(-nl,0.))*vec3(.94,1.17,.48);
    }
  }
  alpha*=1.-vTransition;
  outColor=vec4(encodeLight(col),alpha);
}`;
  const contactVertex =
    head +
    math +
    `
layout(location=0) in vec3 aP;
layout(location=4) in vec4 aInstance;
layout(location=5) in vec4 aPose;
layout(location=6) in vec4 aExtra;
uniform mat4 uVP;
uniform int uKind;
out vec2 vFoot;
out float vStrength;
void main(){
 vFoot=vec2(aP.x*2.,aP.y*2.-1.);
 bool fallen=uKind==5||uKind==6||uKind==7;
 vec2 axes=uKind==6?vec2(.049,.44):uKind==7?vec2(.21,.52):uKind==5?vec2(.27,.52):vec2(.13,.16);
 float elevation=max(0.,aInstance.y-terrain(aInstance.xz));
 vec2 local=vFoot*axes*aInstance.w*(fallen?1.:1.-aExtra.z);
 local*=1.+min(.65,elevation*1.5);
 vec2 p=rot(local,aPose.xy)+aInstance.xz;
 vStrength=(fallen?.30:.32)*exp(-elevation*(fallen?19.:3.));
 gl_Position=uVP*vec4(p.x,terrain(p)+(fallen?aExtra.z:0.)+.004,p.y,1.);
}`;
  const contactFragment =
    head +
    `
in vec2 vFoot;in float vStrength;out vec4 outColor;
void main(){float f=max(0.,1.-dot(vFoot,vFoot));
 outColor=vec4(vec3(1.-vStrength*f*f),1.);
}`;
  const full =
    head +
    `
out vec2 uv;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);uv=p;gl_Position=vec4(p*2.-1.,1.,1.);}
`;
  // Reproject adjacent perspective views onto the same eye ray before blending.
  const distantVertex =
    head +
    math +
    `
layout(location=0) in vec3 aP;
layout(location=2) in vec2 aUV;
layout(location=4) in vec4 aInstance;
layout(location=5) in vec4 aPose;
layout(location=6) in vec4 aExtra;
uniform mat4 uVP;
uniform vec3 uEye;
uniform float uTime,uWind;
out vec2 vTile;
flat out vec4 vViews;
flat out vec4 vCapture,vViewDelta,vViewAxes;
flat out vec2 vAppearance; out vec3 vTreeWorld;
void main(){
 vec2 toEye=normalize(uEye.xz-aInstance.xz+vec2(.00001,0.));
 vec2 right=vec2(toEye.y,-toEye.x);
 float angle=(atan(toEye.x,toEye.y)+atan(aPose.y,aPose.x))*(${atlasViews}.0/6.283185307);
 float i=floor(angle);
 vViews=vec4(mod(i,${atlasViews}.0),mod(i+1.,${atlasViews}.0),aExtra.z,fract(angle));
 vTile=aUV;
 vAppearance=vec2(aPose.w,aExtra.w);
 vCapture=vec4(aExtra.xy,length(uEye.xz-aInstance.xz)/aInstance.w,(uEye.y-aInstance.y)/aInstance.w);
 vec2 delta=(fract(angle)-vec2(0.,1.))*(6.283185307/${atlasViews}.0);
 vViewDelta=vec4(cos(delta),sin(delta));
 vViewAxes=vec4(toEye*vViewDelta.x-right*vViewDelta.z,toEye*vViewDelta.y-right*vViewDelta.w);
 float h=(aP.y*aExtra.y-.5)*aInstance.w;
 float wind=.52+.36*gust(aInstance.xz,uTime-.24)+.12*sin(uTime*1.29+aPose.z*6.28+h*.17);
 vec2 xz=aInstance.xz+right*aP.x*aInstance.w*aExtra.x+vec2(1.,.33)*stemLever(max(0.,h))*.00138*uWind*wind;
 vTreeWorld=vec3(xz.x,aInstance.y+h,xz.y); gl_Position=uVP*vec4(vTreeWorld,1.);
}`;
  const distantFragment =
    head +
    radiometry +
    canopyFns +
    `
uniform highp sampler2DArray uAtlas,uTreeNormals;
uniform vec3 uDirect,uSky,uLight,uEye;
uniform float uLowSun;
uniform mat4 uLightVP;
in vec2 vTile; flat in vec4 vViews,vCapture,vViewDelta,vViewAxes;
flat in vec2 vAppearance; in vec3 vTreeWorld;
layout(location=0) out vec4 color;
layout(location=1) out vec4 depthMoment;
struct TreeSample{vec4 color;vec3 normal;float sky;float rayFraction;};
TreeSample readTree(float col,vec2 cs,vec2 toward,vec2 dx,vec2 dy){
 float layer=vViews.z*${atlasViews}.0+col;
 vec2 plane=vTile*vCapture.xy-vec2(.5*vCapture.x,.5);
 vec3 coarseUV=vec3(vTile,layer);
 float alpha=textureGrad(uAtlas,coarseUV,2.5*dx,2.5*dy).a;
 float packedZ=textureGrad(uTreeNormals,coarseUV,2.5*dx,2.5*dy).b;
 float z=vCapture.x*(packedZ/max(alpha,.01)-.5)*smoothstep(.015,.22,alpha);
 // Intersect the live camera ray with a plane at this source-view depth.
 // Limit parallax inside the crown so the atlas lookup stays on its view.
 float inv=1./max(1.,vCapture.z*cs.x+plane.x*cs.y);
 float t=clamp((z+plane.x*cs.y)*inv,-.27,.27);
 vec2 p=vec2(plane.x*cs.x+t*(vCapture.z*cs.y-plane.x*cs.x),mix(plane.y,vCapture.w,t));
 p.y-=${bakeEyeHeight};
 p*=${bakeDistance}.0/(${bakeDistance}.0-z);
 vec2 tile=(p+vec2(vCapture.x*.5,${bakeEyeHeight}+.5))/vCapture.xy;
 vec3 uv=vec3(tile,layer);
 vec4 c=textureGrad(uAtlas,uv,dx,dy);
 if(any(lessThan(tile,vec2(0.)))||any(greaterThan(tile,vec2(1.))))c=vec4(0.);
 vec4 b=textureGrad(uTreeNormals,uv,dx,dy)/max(.002,c.a);
 vec2 xy=2.*b.rg-1.;
 float r2=min(1.,dot(xy,xy));xy*=2.*sqrt(1.-r2);
 vec2 horizontal=vec2(toward.y,-toward.x)*xy.x+toward*(1.-2.*r2);
 vec3 normal=vec3(horizontal.x,xy.y,horizontal.y);
 float depth=clamp(((b.b-.5)*vCapture.x+plane.x*cs.y)*inv,-.27,.27);
 return TreeSample(c,normal*c.a,b.a*c.a,depth*c.a);
}
void main(){
 vec2 dx=dFdx(vTile),dy=dFdy(vTile);
 TreeSample a=readTree(vViews.x,vViewDelta.xz,vViewAxes.xy,dx,dy);
 TreeSample b=readTree(vViews.y,vViewDelta.yw,vViewAxes.zw,dx,dy);
 float f=smoothstep(.05,.95,vViews.w);
 vec4 tree=mix(a.color,b.color,f);
 float coverage=tree.a*vAppearance.y;
 if(coverage<.002)discard;
 vec3 n=normalize(mix(a.normal,b.normal,f)+vec3(.00001));
 float foliageSky=mix(a.sky,b.sky,f)/tree.a,depth=mix(a.rayFraction,b.rayFraction,f)/tree.a;
 vec3 p=mix(vTreeWorld,uEye,depth);
 vec3 q=(uLightVP*vec4(p,1.)).xyz*.5+.5;
 float sky=canopyAt(q,p.y,2.);
 vec3 albedo=tree.rgb/max(tree.a,.002);albedo*=albedo;
 vec3 radiance=albedo*vAppearance.x*(uSky*foliageSky*(.58+.42*sky)*(.73+.27*n.y)
             +uDirect*((.047+.88*max(dot(n,uLight),0.))*sky*(.65+.32*uLowSun)
             +uLowSun*vec3(.11,.080,.042)*sqrt(sky)*foliageSky));
 color=vec4(encodeLight(radiance),coverage);
 depthMoment=vec4((1.-depth)/(gl_FragCoord.w*${clipFar}.0),0.,0.,coverage);
}`;
  const sceneDistance = `
float linearDepth(float z){return (.13*${clipFar}.0)/(${clipFar}.0-z*(${clipFar}.0-.13));}
float distantWeight(float metres){return smoothstep(${meshStart}.0,${meshEnd}.0,metres);}
`;
  const sky =
    head +
    radiometry +
    math +
    `
in vec2 uv;out vec4 outColor;
uniform vec3 uForward,uRight,uUp,uLight,uSun,uMoon,uZenith,uHorizon,uDirect,uSky,uEye;
uniform float uDay,uTwilight,uLunarIntensity,uTime;
uniform sampler2D uLuna;
void main(){
 vec2 v=uv*2.-1.;vec3 ray=normalize(uForward+v.x*uRight+v.y*uUp);
 float h=max(0.,ray.y),mu=dot(ray,uSun),angle=length(ray-uSun);
 float horizon=exp(-3.7*pow(h,.76));
 vec3 c=mix(uZenith,uHorizon,horizon);
 // Rayleigh phase darkens the sky at right angles to the sun. A broader
 // aerosol lobe and a narrow solar aureole brighten the sunward horizon.
 c*=mix(1.,.76+.29*mu*mu,uDay);
 float twilight=uTwilight;
 c+=vec3(.78,.26,.045)*pow(max(0.,mu),5.)*twilight*(.38+.62*horizon);
 c+=uDirect*.24/(1.+34.*angle*angle)*smoothstep(-.01,.055,uSun.y);
 float lunar=length(ray-uMoon);
 c+=vec3(.043,.069,.11)*exp(-8.*lunar)*uLunarIntensity;
 // A high, wind-advected ice-cloud sheet, evaluated entirely in angular sky space.
 vec2 cirrus=ray.xz/max(.055,ray.y+.04); cirrus+=vec2(.00011,-.00006)*uTime;
 vec2 q=vec2(cirrus.x+.38*cirrus.y,cirrus.y-.27*cirrus.x);
 float warp=field(q*.56,151u);
 float ice=.54*field(q*vec2(.72,2.8)+warp,153u)+.31*field(q*vec2(2.7,9.4)+1.9*warp,154u)
          +.15*field(q*vec2(7.7,28.)+3.8*warp,155u);
 float cloud=smoothstep(.55,.77,ice)*smoothstep(-.015,.12,ray.y);
 c=mix(c,.66*uHorizon+.34*uDirect*(.24+.76*pow(max(0.,mu),4.)),cloud*(.16+.15*uDay));
 // Keep the lunar disc legible through small canopy openings; its angular size is fixed.
 float sunR=.00465,moonR=.0093,aa=max(.00009,.52*fwidth(angle));
 float solarDisc=1.-smoothstep(sunR-aa,sunR+aa,angle);
 c+=solarDisc*(vec3(1.5)+uDirect*14.)*smoothstep(-.016,.016,uSun.y)*(1.-.62*cloud);
 vec3 side=normalize(cross(uMoon,vec3(0,1,0))),up=cross(side,uMoon);
 vec2 disc=vec2(dot(ray,side),dot(ray,up))/moonR;
 vec3 rock=texture(uLuna,clamp(.5+.5*disc,0.,1.)).rgb;
 float edge=max(.00009,.52*fwidth(lunar));
 float moonDisc=(1.-smoothstep(moonR-edge,moonR+edge,lunar))*smoothstep(-.016,.016,uMoon.y);
 vec3 moonNormal=normalize(disc.x*side+disc.y*up-uMoon*sqrt(max(0.,1.-dot(disc,disc))));
 float lunarSun=max(0.,dot(moonNormal,uSun));
 vec3 lunarSurface=vec3(1.1,1.08,.99)*(.54+2.55*pow(rock.r,2.2))*(.012+sqrt(lunarSun));
 c=mix(c,lunarSurface+c*uDay*.82,moonDisc*(1.-.60*cloud));
 // Beyond the last resolved boles a low ray still passes through forest.
 // Integrate the unresolved stand to its canopy horizon, with a finite mean
 // free path for wood/foliage and intervening atmospheric extinction.
 if(ray.y<.33){
   vec2 az=ray.xz/max(.001,length(ray.xz));
   vec2 stand=uEye.xz+az*310.;
   float terrainY=terrain(stand),height=terrainY+55.+14.*field(stand*.011,67u)-uEye.y;
   float lengthInWoods=clamp(height/max(.018,ray.y)-244.,0.,1250.);
   float occupancy=1.-exp(-lengthInWoods/(48.+26.*wetness(stand)));
   float horizonLight=.45+.55*max(.0,dot(az,-uLight.xz));
   vec3 woods=vec3(.034,.052,.030)*(uSky+uDirect*(.14+.18*horizonLight));
   float air=1.-exp(-.0010*(260.+68.*horizonLight));
   vec3 aerial=mix(woods,uHorizon*(.30+.15*horizonLight),air);
   c=mix(c,aerial,occupancy);
 }
 outColor=vec4(encodeLight(c),1.);
}`;
  const mist =
    head +
    radiometry +
    math +
    floorField +
    canopyFns +
    sceneDistance +
    `
in vec2 uv;out vec4 outColor;
uniform vec3 uEye,uForward,uRight,uUp,uLight,uDirect,uSky,uHorizon;
uniform float uDay,uLowSun;
uniform float uTime,uMist;
uniform highp sampler2D uDepth,uFarBaseDepth,uFarDepth;
uniform highp sampler2DShadow uShadow;
uniform mat4 uLightVP;uniform vec3 uShadowOffset;
void main(){
 vec2 q=uv*2.-1.;vec3 ray=normalize(uForward+uRight*q.x+uUp*q.y);
 float depth=texture(uDepth,uv).r;
 float rayScale=1./max(.001,dot(ray,uForward)),nearZ=linearDepth(depth);
 float blend=distantWeight(nearZ*rayScale*length(ray.xz)),z=nearZ;
 if(blend>0.){
   vec4 layer=texture(uFarDepth,uv);
   float farZ=linearDepth(texture(uFarBaseDepth,uv).r)*(1.-layer.a)+layer.r*${clipFar}.0;
   z=mix(nearZ,farZ,blend);
 }
 float end=min(250.,z*rayScale);
 float reach=min(end,80.),Tr=1.;vec3 L=vec3(0);
 float mu=clamp(dot(ray,uLight),-1.,1.),cosAngle=max(mu,0.);
 float mie=.72*.6636/pow(1.3364-1.16*mu,1.5)+.28*.96/pow(1.04+.40*mu,1.5);
 float forward=.18+.51*mie;

 // Integrate on fixed distance intervals. The last interval grows continuously
 // as the sight line lengthens, so walking never switches the whole sampling grid.
 const int N=38;
 for(int i=0;i<N;i++){
   float x=float(i)/float(N),xn=float(i+1)/float(N);
   float start=80.*x*x;
   if(start>=reach)break;
   float ds=min(reach,80.*xn*xn)-start,t=start+.5*ds;
   vec3 p=uEye+ray*t;
   vec4 soil=textureLod(uFloorField,floorUV(p.xz),0.);
   float wet=soil.b;
   float ht=max(0.,p.y-unpackFloor(soil.rg));
   float curl=sin(.19*p.z-.074*uTime+.34*sin(p.y*.61+.14*p.x));
   float drift=.83+.24*sin(dot(p.xz,vec2(.21,.083))-.103*uTime+1.4*curl)+.13*sin(p.z*.35+uTime*.077+p.y*.38);
   drift*=1.+.25*curl*exp(-.44*ht);
   // Cold air settles in shallow hollows. The lifted filaments drift across
   // the field and retain their position in the world as the observer moves.
   float moisture=smoothstep(.46,.78,wet);
   float curl2=sin(p.x*.24+p.z*.095+curl*.82-uTime*.105);
   float bank=smoothstep(-.47,.63,curl2+.41*sin(p.z*.44+p.x*.11+uTime*.057));
   float fold=sin(.46*p.x-.29*p.z+.41*curl+.16*uTime);
   float layer=ht-(1.02+.81*curl2+.48*sin(.21*p.z+.11*p.x+uTime*.074)+.32*fold);
   bank*=.48+.52*smoothstep(-.37,.65,fold+sin(.38*p.z+.16*p.x-uTime*.096));
   float veil=moisture*bank*exp(-layer*layer*.77)*(.52+.48*curl*curl);
   float density=uMist*((.00165+.00105*wet+.0028*exp(-.35*ht))*drift+.028*veil);
   density*=mix(1.,.26,smoothstep(17.,36.,ht));
   vec3 sh=(uLightVP*vec4(p,1.)).xyz*.5+.5;

   float sun=canopyAt(sh,p.y,3.45);
   sh+=uShadowOffset;
   vec2 edge=min(sh.xy,1.-sh.xy);
   float inside=smoothstep(.012,.078,min(edge.x,edge.y));
   if(inside>.0 && sh.z>.0 && sh.z<1.){
     float opaque=texture(uShadow,vec3(sh.xy,sh.z-.00052));
     sun*=mix(1.,opaque,inside);
   }
   float a=1.-exp(-density*ds);
   vec3 radiance=uSky*(.20+.16*sun)+sun*forward*uDirect*(.192+.012*uDay+.32*uLowSun);
   radiance+=veil*(uSky*.48+uDirect*sun*.065);
   L+=Tr*radiance*a;Tr*=1.-a;
 }
 float tail=exp(-max(end-reach,0.)*.0037*uMist*mix(1.,.035,smoothstep(.0,.40,ray.y)));
 L+=Tr*(1.-tail)*(.31*uHorizon+.27*uSky+uLowSun*uDirect*(.018+.085*pow(cosAngle,4.)));Tr*=tail;
 outColor=vec4(encodeLight(L),Tr);
}`;
  const composite =
    head +
    radiometry +
    sceneDistance +
    `
in vec2 uv;out vec4 outColor;
uniform sampler2D uScene,uFog,uDistantScene;uniform highp sampler2D uDepth;
uniform vec2 uFocal,uPitch; uniform float uDay,uAdaptation;
uniform vec2 uFogSize;
float viewZ(vec2 p){return linearDepth(texture(uDepth,p).r);}
vec3 viewPos(vec2 p){float z=viewZ(p);return vec3((2.*p-1.)*uFocal,-1.)*z;}
float contactAt(vec2 centre,vec3 p) {
 vec3 raw=cross(dFdx(p),dFdy(p));
 vec3 n=raw*inversesqrt(max(dot(raw,raw),1e-18));
 if(-p.z>42.)return 1.;
 vec2 scale=1./(-2.*p.z*uFocal);
 float blocked=0.;
 // A horizon immediately above the tangent blocks more diffuse sky than
 // a distant pinna in the same direction. Work in metric view coordinates.
 for(int i=0;i<6;i++){
   float a=(float(i)+.34)*1.04719755;
   vec2 axis=vec2(cos(a),sin(a))*scale;
   float horizon=0.;
   for(int j=0;j<3;j++){
     float radius=j==0?.085:j==1?.36:1.22;
     vec2 sampleUV=clamp(centre+axis*radius,0.,1.);
     vec3 delta=viewPos(sampleUV)-p;
     float d=length(delta);
     float sine=max(0.,dot(n,delta)/max(d,.001)-.095);
     horizon=max(horizon,sine*(1.-smoothstep(.42*radius,2.1*radius,d)));
   }
   blocked+=horizon;
 }
 return 1.-.72*blocked/6.*(1.-smoothstep(18.,42.,-p.z));
}
vec3 filmResponse(vec3 lin){
 // AgX log exposure curve in its inset primaries; invert the inset only
 // after mapping to display light. This preserves hue into the shoulder.
 const mat3 inset=mat3(.84248,.04233,.04238,.07843,.87847,.07843,.07909,.07920,.87919);
 const mat3 outset=mat3(1.1969,-.0529,-.0529,-.0980,1.1519,-.0980,-.0990,-.0990,1.1510);
 vec3 x=clamp((log2(max(inset*lin,vec3(.00001)))+12.47393)/16.5,0.,1.);
 vec3 x2=x*x,x4=x2*x2;
 vec3 sigmoid=15.5*x4*x2-40.14*x4*x+31.96*x4-6.868*x2*x+.4298*x2+.1191*x-.00232;
 return clamp(outset*pow(max(vec3(0.),sigmoid),vec3(2.20)),0.,1.);
}
void main(){
 vec3 encoded=texture(uScene,uv).rgb;vec3 c=decodeLight(encoded);
 // A crown high above the eye is still nearby in plan and must retain its
 // underside when looking up. Use the same horizontal range as the fog pass.
 vec3 p=viewPos(uv);
 float blend=distantWeight(length(vec2(p.x,-p.z*uPitch.y-p.y*uPitch.x)));
 if(blend>0.){
   vec3 farColor=texture(uDistantScene,uv).rgb;
   c=mix(c,decodeLight(farColor),blend);
 }
 vec2 grid=uv*uFogSize-.5,cell=floor(grid),f=fract(grid);
 float z=viewZ(uv),sum=0.;vec4 haze=vec4(0);
 for(int j=-1;j<=2;j++)for(int i=-1;i<=2;i++){
   vec2 o=vec2(i,j),p=(cell+o+.5)/uFogSize;
   vec2 delta=o-f;float w=exp(-.69*dot(delta,delta));
   w*=.001+1./(1.+abs(viewZ(p)-z)*5./max(z,.7));
   haze+=texture(uFog,p)*w;sum+=w;
 }
 haze/=max(sum,.00001);c=c*contactAt(uv,viewPos(uv))*haze.a+decodeLight(haze.rgb);
 float vignette=1.-.15*dot(uv-.5,uv-.5)*2.;
 c*=vignette*1.13*uAdaptation;
 float mesopic=1.-smoothstep(.018,.37,dot(c,vec3(.23,.65,.12)));
 float luminance=dot(c,vec3(.23,.65,.12));
 c=mix(c,luminance*vec3(.77,.96,1.18),(.045+.33*mesopic)*(1.-.94*uDay));
 vec3 tone=clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.,1.);
 tone=mix(tone,filmResponse(c*1.20),.82*uDay);
 vec3 srgb=mix(12.92*tone,1.055*pow(tone,vec3(1./2.4))-.055,step(vec3(.00313),tone));
 float d=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
 outColor=vec4(srgb+d/255.,1.);
}`;
  // A thin lens focused on the median distance around the sight line. Circle
  // of confusion is in pixels, derived from entrance pupil radius in metres.
  const lens =
    head +
    sceneDistance +
    `
in vec2 uv;out vec4 outColor;
uniform sampler2D uImage;uniform highp sampler2D uDepth;
uniform vec2 uScreen;uniform float uPupilPixels;
float depthAt(vec2 q){return linearDepth(texture(uDepth,q).r);}
float median3(float a,float b,float c){return max(min(a,b),min(max(a,b),c));}
void main(){
 vec2 offset=vec2(.013,.011);
 float centre=depthAt(vec2(.5));
 float f=median3(median3(centre,depthAt(vec2(.5)+offset),depthAt(vec2(.5)-offset)),
                 depthAt(vec2(.5)+offset*vec2(-1.,1.)),depthAt(vec2(.5)+offset*vec2(1.,-1.)));
 // A narrow leaf can fit entirely between the wide autofocus samples.
 if(centre<1.2){
   vec2 dx=vec2(2.5/uScreen.x,0.),dy=vec2(0.,2.5/uScreen.y);
   vec4 neighbours=vec4(depthAt(vec2(.5)+dx),depthAt(vec2(.5)-dx),
                        depthAt(vec2(.5)+dy),depthAt(vec2(.5)-dy));
   if(dot(step(abs(neighbours-centre),vec4(.015+.08*centre)),vec4(1.))>=2.)f=centre;
 }
 float z=depthAt(uv);
 float coc=min(16.,uPupilPixels*abs(1./z-1./f));
 vec3 source=textureLod(uImage,uv,0.).rgb;
 // When a sunlit blade projects smaller than a pixel, preserve the local
 // mean radiance instead of resolving it to a single bright sample.
 if(coc<1.4 && z>3. && z<90.){
   vec3 area=textureLod(uImage,uv,1.).rgb, luma=vec3(.23,.65,.12);
   float contrast=abs(dot(source-area,luma))/(.15+dot(area,luma));
   float weight=.49*smoothstep(.055,.26,contrast)*smoothstep(3.,9.,z);
   source=sqrt(mix(source*source,area*area,weight));
 }
 if(coc<.57){outColor=vec4(source,1.);return;}
 float lod=clamp(log2(max(1.,.41*coc)),0.,3.);
 vec3 sum=source*source;float weight=1.;
 for(int i=0;i<22;i++){
   float s=(float(i)+.5)/22.,angle=float(i)*2.399963;
   vec2 q=clamp(uv+vec2(cos(angle),sin(angle))*sqrt(s)*coc/uScreen,0.,1.);
   float nz=depthAt(q);
   float allow=nz<z ? smoothstep(.0,sqrt(s)*coc+.01,uPupilPixels*abs(1./nz-1./f)) : 1.;
   vec3 col=textureLod(uImage,q,lod).rgb;sum+=col*col*allow;weight+=allow;
 }
 outColor=vec4(mix(source,sqrt(sum/weight),smoothstep(.57,1.7,coc)),1.);
}`;
  return {
    lens,
    clipFar,
    meshStart,
    meshEnd,
    bakeDistance,
    bakeEyeHeight,
    atlasViews,
    treeTypes,
    distantVertex,
    distantFragment,
    vertex,
    surface,
    shadow,
    transmission,
    contactVertex,
    contactFragment,
    full,
    surveyFloor,
    sky,
    mist,
    composite,
  };
})();
