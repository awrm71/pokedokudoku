"""Draw frontend/type-cards.png: the moving type icons shown on the board headers.

18 rows (one per type, in ORDER), 24 frames each, 20x20 dots with a 1-dot gap all
round so a neighbour never shows. type-cards.css plays them. The videos use the
same drawings. Needs Pillow. Run from the repo root:
    python scripts/gen_type_cards.py
"""
import math
from PIL import Image
S, N, TAU = 20, 24, 2*math.pi
W=(255,255,255,255); INK=(34,32,20,255)
class C:
  def __init__(s): s.p={}
  def set(s,x,y,c):
    x,y=round(x),round(y)
    if 0<=x<S and 0<=y<S:
      if c is None: s.p.pop((x,y),None)
      else: s.p[x,y]=c
  def fill(s,f,c):
    for y in range(S):
      for x in range(S):
        if f(x,y): s.set(x,y,c)
def fire(k):
  g=C(); t=(k//2*2)/N
  def body(x,y,sc,lift,ph):
    h=(18.6-lift-y)/ (17.2*sc)                       # 0 at the base, 1 at the tip
    if h<0 or h>1: return False
    w=7.2*sc*(math.sin(math.pi*min(1,(h*.9+.17)))**.8)*(1-h**2.2)
    sway=2.6*h**1.5*math.sin(TAU*(t*2-h*.55)+ph); return abs(x-9.5-sway)<=w
  tall=1+.05*math.sin(TAU*t*3)
  g.fill(lambda x,y:body(x,y,tall,0,0),W)
  for side,ph in((-1,0),(1,.5)):                     # side tongues grow out of the body, thick at the root
    a=(t+ph)%1; top=12-5*math.sin(math.pi*a)**2
    g.fill(lambda x,y:top<=y<=15 and abs(x-(9.5+side*(5.4+.9*(15-y)/8)))<=.4+2.2*(y-top)/(15.6-top),W)
  g.fill(lambda x,y:body(x,y,.62+.05*math.sin(TAU*t*3+1),0,.4),(255,200,60,255))
  g.fill(lambda x,y:body(x,y,.33+.04*math.sin(TAU*t*3+2),0,.8),(232,64,0,255))
  for x0,ph,n in((5,0,1),(14,.5,1)):        # sparks rise the whole way and shrink out
    a=(t+ph)%1
    if a<.55: x=x0+1.2*math.sin(TAU*a*2); y=8-a*15; g.set(x,y,W if a<.35 else (255,200,60,255)); a<.25 and g.set(x,y+1,W)
  return g
def drop(g,cx,top,h,w):
  def f(x,y):
    q=(y-top)/h
    if q<0 or q>1: return False
    r=w*(q/.62)**1.25 if q<.62 else w*math.sqrt(max(0,1-((q-.62)/.40)**2)); return abs(x-cx)<=r+.25
  g.fill(f,W); return f
def water(k):
  g=C(); tint=(150,205,255,255)
  if k<13: q=k/13; h,w,top=16.5+.8*math.sin(TAU*q*2),6.2-.45*math.sin(TAU*q*2),1        # wobbles gently
  elif k<16: a=k-13; h,w,top=[(17.5,5.6,1.5),(16,5,3.5),(12.5,4.6,7)][a]                 # pulls away and falls
  else: h=0
  if h:
    f=drop(g,9.5,top,h,w)
    for i in range(int(h*.32)): x=9.5-w*.52+(1 if i>h*.2 else 0); y=top+h*.5+i; f(x,y) and g.set(x,y,tint)
  if 16<=k<20:                                                                            # one low splash with two arms
    a=k-16; r=[6,8,9,9.4][a]; hh=[4,3,2,1][a]; arm=[4,7,6,2][a]
    g.fill(lambda x,y:y>19-hh*(1-((x-9.5)/(r+.5))**2) and abs(x-9.5)<=r,W)
    if a<3:
      for sd in(-1,1):
        for i in range(arm): g.set(9.5+sd*(r*.55+i*.55),18-hh*.6-i,W); g.set(9.5+sd*(r*.55+i*.55-1),18-hh*.6-i,W if i<arm-1 else None)
  if k>=18:
    a=(k-17)/7; e=1-(1-a)**2; f=drop(g,9.5,1,2+14.5*e,1+5.2*e)
    if k>21: [g.set(6.3,9.5*e+i,tint) for i in range(4)]
  return g
BOLT=[(13,0),(4,11),(9,11),(6,19),(16,8),(10.5,8),(14.5,0)]
def inside(P,x,y):
  r=False;j=len(P)-1
  for i in range(len(P)):
    (a,b),(c,d)=P[i],P[j]
    if (b>y)!=(d>y) and x<(c-a)*(y-b)/(d-b)+a: r=not r
    j=i
  return r
def zig(g,x,y,sx,n):
  for i in range(n):                                  # two-dot-thick zigzag heading outward
    X=x+sx*i; Y=y+(i%4 if i%4<3 else 1); g.set(X,Y,INK); g.set(X,Y+1,INK)
def electric(k):
  g=C(); q=k%12; first=k<12; dx=1 if q==6 else 0
  shape={(x,y) for x in range(S) for y in range(S) if inside(BOLT,x-dx+.01,y+.5)}
  for x,y in shape: g.set(x,y,INK)
  if 3<=q<=8:
    c=(q-3)*4-1
    for x,y in shape:
      if c<=y<c+4 and (x+1,y) in shape and (x-1,y) in shape: g.set(x,y,(255,246,190,255))
  if q in(6,7,8,9):
    n=[3,5,5,3][q-6]; o=0 if q<9 else 2
    if first: zig(g,3-o,5,-1,min(n,4)); zig(g,15+o,12,1,min(n,5))
    else: zig(g,3-o,13,-1,min(n,4)); zig(g,16+o,3,1,min(n,4))
  return g
def rot(pts,a,cx=9.5,cy=9.5): c,s=math.cos(a),math.sin(a); return [(cx+(x-cx)*c-(y-cy)*s,cy+(x-cx)*s+(y-cy)*c) for x,y in pts]
def poly(g,P,c): g.fill(lambda x,y:inside(P,x+.01,y+.01),c)
def line(g,x0,y0,x1,y1,c,th=1):
  n=int(max(abs(x1-x0),abs(y1-y0),1)*2)
  for i in range(n+1):
    x,y=x0+(x1-x0)*i/n,y0+(y1-y0)*i/n
    for a in range(th):
      for b in range(th): g.set(x+a-(th-1)/2,y+b-(th-1)/2,c)
def grass(k,I,T):
  g=C(); a=.16*math.sin(TAU*k/N)+.05*math.sin(TAU*2*k/N)
  def leaf(x,y): 
    (u,v),=rot([(x,y)],-a-.75,4,18); h=(18-v)/18.5; return 0<=h<=1 and abs(u-4)<=5.2*math.sin(math.pi*h**.8)**.9
  g.fill(leaf,I)
  p=lambda h,o=0:rot([(4+o,18-h*18.5)],a+.75,4,18)[0]
  line(g,*p(-.08),*p(.80),T)
  for h in(.3,.5): line(g,*p(h),*p(h+.12,2.8),T); line(g,*p(h),*p(h+.12,-2.8),T)
  return g
def psychic(k,I,T):
  g=C(); t=k/N
  def f(x,y):
    r=math.hypot(x-9.5,y-9.5); return r<=9.8 and (r<2.3+.5*math.sin(TAU*t) or (r>3.4 and ((r-3.2-t*4.2)%4.2)<1.9))
  g.fill(f,I); return g
def dragon(k,I,T):
  g=C(); w=math.sin(TAU*2*k/N); d=3.2*w
  for s in(-1,1):
    X=lambda x:9.5+s*x
    poly(g,[(X(1),8),(X(4),5+d*.3),(X(9.6),2+d),(X(9.2),8+d*.8),(X(7),7.6+d*.6),(X(6.2),11+d*.4),(X(4.2),9.6+d*.3),(X(2.6),13),(X(0),12)],I)
    line(g,X(1),5-w*.4,X(2.4),2-w*.4,I)
  poly(g,[(7,4-w*.4),(12.3,4-w*.4),(12.6,9),(11.4,14),(9.8,19.5),(8.2,14),(6.8,9)],I)
  g.set(8,7-w*.4,T); g.set(11,7-w*.4,T); return g
def ghost(k,I,T):
  g=C(); t=k/N; y0=2+round(1.4*math.sin(TAU*t)); 
  def f(x,y):
    v=y-y0; 
    if v<0: return False
    if v<7: return (x-9.5)**2+(v-7)**2<=7.4**2+.5
    return abs(x-9.5)<=7.3 and v<=13.2+1.7*math.sin(x*1.25+TAU*t*2)
  g.fill(f,I); blink=k in(14,15); lx=round(math.sin(TAU*t))
  for ex in(6,12):
    for a in range(2):
      for b in range(1 if blink else 4): g.set(ex+a+lx,y0+(7 if blink else 5)+b,T)
  return g
def steel(k,I,T):
  g=C(); a=math.pi/3*(k/N); P=[(9.5+9.6*math.cos(a+i*math.pi/3),9.5+9.6*math.sin(a+i*math.pi/3)) for i in range(6)]
  poly(g,P,I); g.fill(lambda x,y:math.hypot(x-9.5,y-9.5)<4.3,None)
  c=-14+k*2.6                                          # a glint sweeps across
  for (x,y) in list(g.p):
    if c<=x+y-10<c+4: g.p[x,y]=(176,205,226,255)
  return g
def ice(k,I,T):
  g=C(); a0=math.pi/6
  for i in range(6):
    a=a0+i*math.pi/3; p=lambda r,o=0:(9.5+r*math.cos(a+o),9.5+r*math.sin(a+o)); line(g,*p(0),*p(9.3),I)
    for o in(-.42,.42): line(g,*p(5),*p(8.2,o),I)
  tw=k//4%6; a=a0+tw*math.pi/3; [g.p.__setitem__(q,(255,255,255,255)) for q in list(g.p) if math.hypot(q[0]-9.5,q[1]-9.5)>3 and abs((math.atan2(q[1]-9.5,q[0]-9.5)-a+math.pi)%TAU-math.pi)<.5]; g.fill(lambda x,y:math.hypot(x-9.5,y-9.5)<2.2,I); return g
def bug(k,I,T):
  g=C(); w=math.sin(TAU*3*k/N); up=round(.6*w)
  for i,y in enumerate((8,11.5,15)):
    for s in(-1,1):
      z=w*(1 if (i+(s>0))%2 else -1); line(g,9.5+s*4,y,9.5+s*7.4,y-1+z,I); line(g,9.5+s*7.4,y-1+z,9.5+s*9,y+1.5+z,I)
  for s in(-1,1): line(g,9.5+s*1.5,4,9.5+s*(3.4+.8*w),.4,I)
  g.fill(lambda x,y:((x-9.5)/3.4)**2+((y-5)/2.6)**2<=1,I); g.fill(lambda x,y:((x-9.5)/5.9)**2+((y-12.4)/6.6)**2<=1,I)
  op=1 if k in(9,10,11,12,13,14) and k%2 else 0
  for y in range(7,19): g.set(9,y,T); g.set(10,y,T) if op or y<8 else None
  for x,y in((6,11),(13,11),(6,15),(13,15)): g.set(x,y,T); g.set(x,y+1,T)
  return g
def flying(k,I,T):
  g=C(); w=math.sin(TAU*2*k/N); lift=w*3.2
  tip=lambda x,y:(x,y-lift*(x/19)**1.3*1.0)
  for i,(x1,y1,x2,y2) in enumerate(((2,14,19.4,3.6),(3,15.4,17.6,8),(4,16.8,15,12),(5,18,11.6,15.6))):
    P=[(1,12.5),tip((x1+x2)/2-1,(y1+y2)/2-3.4),tip(x2,y2),tip((x1+x2)/2+1,(y1+y2)/2+1.3),(x1,y1+1.2)]; poly(g,P,I)
  for (x2,y2) in((17.4,6.4),(15,10.6),(12,14.2)): line(g,5,14.4,*tip(x2,y2),T)
  return g
def star(g,cx,cy,r,c,p=.55): g.fill(lambda x,y:(abs(x-cx)/r)**p+(abs(y-cy)/r)**p<=1.0,c)
def fairy(k,I,T):
  g=C(); t=k/N; star(g,8.5,11,8.6+.9*math.sin(TAU*t*2),I,.62)
  for cx,cy,ph in((16.5,4,0),(3,3,.5),(17,17,.75)):
    r=3.2*math.sin(math.pi*((t+ph)%1)); r>.9 and star(g,cx,cy,r,I,.7)
  g.set(8,10,T) if k%12<6 else g.set(9,11,T); return g
def rock(k,I,T):
  g=C(); q=k%12; j=[0,0,0,0,0,0,1,-1,1,0,0,0][q]; hop=[0,0,0,0,0,0,2,4,5,4,2,0][q]
  poly(g,[(3+j,18.6),(1+j,13),(3.4+j,7.4),(8+j,4),(13+j,5),(16.6+j,9.6),(17.4+j,15),(15.4+j,18.6)],I)
  line(g,7+j,6,5.4+j,11,T); line(g,5.4+j,11,8.4+j,14,T); line(g,12+j,8,14+j,12.4,T)
  for x,y in((16.6,2.4),(1.4,3.4)):
    if hop: g.fill(lambda X,Y:abs(X-x)<=1.1 and abs(Y-(y+6-hop))<=1,I)
  if not hop: g.set(18.6,18,I); g.set(18.6,17,I); g.set(.4,18,I)
  return g
def normal(k,I,T):
  g=C(); q=(k%12)/12; h=abs(math.sin(math.pi*q)); y=11.2-4.2*h; sq=1.13 if q<.09 or q>.91 else 1
  g.fill(lambda X,Y:((X-9.5)/(7.4*sq))**2+((Y-y-(sq-1)*6)/(7.4/sq))**2<=1,I)
  for a,b in((-3,-4),(-4,-3),(-4,-2)): g.set(9.5+a,y+b+(sq-1)*8,T)
  return g
def fighting(k,I,T):
  g=C(); q=k%12; dx=[0,0,0,-1,-2,-2,2,2,1,1,0,0][q]
  def box(x0,y0,x1,y1,c): g.fill(lambda x,y:x0+dx<=x<=x1+dx and y0<=y<=y1,c)
  for i in range(4): box(3+i*3,4 if i in(1,2) else 5,5+i*3,11,I)
  box(3,8,14,15,I); box(4,16,12,18,I); box(1,9,3,13,I)
  for i in range(1,4): box(2+i*3+.6,5,2+i*3+.9,8,T); 
  for i in range(1,4): [g.set(3+i*3+dx,y,T) for y in range(5,9)]
  for x in range(2,10): g.set(x+dx,11,T)
  if q in(6,7,8):
    r=q-6; 
    for a,b in((0,0),(1,-3),(1,3)): line(g,17+dx*0+r*.5,9+b*(1+r*.3),18.5+r*.5,9+b*(1.3+r*.4),I)
  return g
def poison(k,I,T):                                   # a skull whose jaw drops as poison bubbles rise past it
  g=C(); t=k/N; j=[0,0,0,1,2,2,2,1,0,0,0,0,0,0,0,1,2,2,2,1,0,0,0,0][k]; X,Y=9.5,9-(j>1)
  g.fill(lambda x,y:((x-X)/6)**2+((y-Y)/6.2)**2<=1 and y<=Y+5,I)
  g.fill(lambda x,y:abs(x-X)<=4 and Y+4<=y<=Y+6,I)                  # cheeks and top teeth
  g.fill(lambda x,y:abs(x-X)<=4 and Y+7+j<=y<=Y+8+j,I)              # jaw
  for sx in(-1,1): g.fill(lambda x,y,sx=sx:abs(x-(X+sx*3))<=1.5 and Y-1<=y<=Y+2,T)
  g.fill(lambda x,y:abs(x-X)<=.5 and Y+3<=y<=Y+4,T)
  for sx in(-1.5,1.5): g.fill(lambda x,y,sx=sx:abs(x-(X+sx))<=.5 and Y+6<=y<=Y+8+j,T)
  for x0,ph,r in((1,0,1.1),(18.2,.5,1.1),(18,.0,.6)):             # bubbles
    a=(t+ph)%1; y=18.5-19*a
    if a<.85: g.fill(lambda x,yy:math.hypot(x-x0-.6*math.sin(a*9),yy-y)<=r,I)
  return g
def ground(k,I,T):
  g=C(); q=k%12; s=lambda n:[0,0,0,0,0,1,-1,1,-1,0,0,0][(q-n)%12]
  j=s(0); poly(g,[(1+j,11),(6+j,4),(8+j,5.4),(11+j,1),(18.6+j,11)],I)
  for x,y in((11,4),(12,5),(12,6),(6,7),(7,8)): g.set(x+j,y,T)
  for n,(y,x0,x1) in enumerate(((13,1,18),(16,1,18),(19,1,18))):
    d=s(n+1); [g.set(x+d,y-e,I) for x in range(x0,x1+1) for e in(0,1)]
  return g
def dark(k,I,T):
  g=C(); t=k/N
  g.fill(lambda x,y:math.hypot(x-8.6,y-9.5)<=9 and math.hypot(x-13.4,y-7.6)>7.6,I)
  for cx,cy,ph,R in((13.5,8,0,3.6),(17.5,14,.5,2.2)):
    r=R*abs(math.sin(math.pi*(t+ph))); r>.8 and star(g,cx,cy,r,I,.65)
  return g

# card colour, ink (the same as category-colors.js)
COLORS = {
    "normal": ("#888888", "#ffffff"),
    "fire": ("#E84000", "#ffffff"),
    "water": ("#1B7FE8", "#ffffff"),
    "electric": ("#FFD700", "#16151c"),
    "grass": ("#2DAA4C", "#ffffff"),
    "ice": ("#20CCDD", "#16151c"),
    "fighting": ("#B81414", "#ffffff"),
    "poison": ("#8B2BAE", "#ffffff"),
    "ground": ("#C47A00", "#ffffff"),
    "flying": ("#91B2F5", "#16151c"),
    "psychic": ("#E8205A", "#ffffff"),
    "bug": ("#7DA900", "#ffffff"),
    "rock": ("#A08045", "#ffffff"),
    "ghost": ("#5B3E7A", "#ffffff"),
    "dragon": ("#3425C8", "#ffffff"),
    "dark": ("#2E2B3A", "#ffffff"),
    "steel": ("#6A8FAD", "#ffffff"),
    "fairy": ("#E85FAA", "#ffffff"),
}
rgb = lambda c: tuple(int(c[i:i+2], 16) for i in (1, 3, 5)) + (255,)
if __name__ == "__main__":
    sheet = Image.new("RGBA", (N*(S+2), len(COLORS)*(S+2)))
    for r, (t, (bg, ink)) in enumerate(COLORS.items()):
        for k in range(N):
            g = globals()[t](k) if t in ("fire", "water", "electric") else globals()[t](k, rgb(ink), rgb(bg))
            for (x, y), c in g.p.items(): sheet.putpixel((k*(S+2)+1+x, r*(S+2)+1+y), c)
    sheet.quantize(32).save("frontend/type-cards.png", optimize=True)
    print("wrote", len(COLORS), "types")
