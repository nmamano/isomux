import sys
W,H=1050,720
TH={

 'light':dict(bg='#ffffff',ink='#2d3748',mute='#4a5568',box='#f4f5f7',mach='#6b46c1',machf='#f7f3ff',os='#c53030',osf='#fff5f5',srv='#2b6cb0',srvf='#e7f2ff',out='#2f855a',outf='#effaf3',white='#ffffff',mem='#c05621',memf='#fffaf0',low='#2c7a7b',lowf='#e6fffa'),
 'dark':dict(bg='#1c2128',ink='#e2e8f0',mute='#a0aec0',box='#2d333b',mach='#b794f4',machf='#231f33',os='#fc8181',osf='#2e1f22',srv='#63a4e8',srvf='#1a2a3d',out='#4fc27a',outf='#1b2e24',white='#22272e',mem='#f6ad55',memf='#2e2519',low='#4fd1c5',lowf='#16302e'),
}
def svg(t):
  c=TH[t]; o=[]
  a=o.append
  a(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" font-family="Inter, -apple-system, \'Segoe UI\', Helvetica, Arial, sans-serif">')
  a(f'<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="{c["mute"]}"/></marker></defs>')
  a(f'<rect width="{W}" height="{H}" fill="{c["bg"]}"/>')
  def box(x,y,w,h,stroke,fill,rx=12,dash=None,sw=2):
    d=f' stroke-dasharray="{dash}"' if dash else ''
    a(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')
  def text(x,y,s,size=14,weight=500,fill=None,anchor='start',op=None):
    oo=f' opacity="{op}"' if op else ''
    a(f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" fill="{fill or c["ink"]}" text-anchor="{anchor}"{oo}>{s}</text>')
  def arrow(x1,y1,x2,y2,both=False):
    s=' marker-start="url(#ar)"' if both else ''
    a(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{c["mute"]}" stroke-width="1.8" marker-end="url(#ar)"{s}/>')
  # members
  box(20,160,160,100,c['mute'],c['box'])
  text(100,196,'Members',18,700,c['mute'],'middle'); text(100,218,'browser, phone, API,',12,500,c['mute'],'middle'); text(100,236,'paired computer,',12,500,c['mute'],'middle'); text(100,252,'browser extension',12,500,c['mute'],'middle')
  box(20,24,160,72,c['out'],c['outf'],10,sw=1.5)
  text(100,52,'Browser speech',14,700,c['out'],'middle'); text(100,72,'voice input, read aloud',12,500,c['ink'],'middle'); text(100,88,'e.g. Chrome to Google',11,500,c['ink'],'middle')
  arrow(100,158,100,98)
  box(20,560,160,70,c['mute'],c['box'])
  text(100,590,'Webhooks',16,700,c['mute'],'middle'); text(100,612,'signed, e.g. GitHub',13,500,c['mute'],'middle')
  # machine
  box(200,14,570,694,c['mach'],c['machf'],14)
  text(222,44,'Your machine or cloud account',19,700,c['mach'])
  text(222,66,'Isomux LLC has no access (self-hosted)',14,500,c['mach'],op=0.85)
  box(222,140,110,90,c['mach'],c['white'],10,sw=1.5)
  text(277,176,'TLS',15,700,c['mach'],'middle'); text(277,196,'Caddy or your',12,500,c['mach'],'middle'); text(277,212,'load balancer',12,500,c['mach'],'middle')
  arrow(182,200,220,185,True)
  a(f'<line x1="180" y1="595" x2="277" y2="595" stroke="{c["mute"]}" stroke-width="1.8"/>')
  arrow(277,595,277,232)
  # office OS user
  box(352,84,390,358,c['os'],c['osf'],12,'7 5',2)
  text(368,108,"The office's OS user",15,700,c['os'])
  text(368,126,'a shell here can read everything in this box',12,500,c['os'],op=0.9)
  arrow(334,170,370,170,True)
  box(372,140,350,60,c['srv'],c['white'],10,sw=1.5)
  text(390,164,'Isomux server',15,700,c['srv']); text(390,186,'sign-in, room access, packs, audit log, hooks',12,500,c['ink'])
  box(372,210,350,52,c['srv'],c['white'],10,sw=1.5)
  text(390,232,'Agents, terminals, apps, runs',15,700,c['srv']); text(390,251,'of members without their own OS user',12,500,c['ink'])
  box(372,272,350,46,c['srv'],c['white'],10,sw=1.5)
  text(390,292,'Secret proxy',15,700,c['srv']); text(390,310,'agents hold placeholders, not values',12,500,c['ink'])
  box(372,328,350,104,c['srv'],c['white'],10,sw=1.5)
  text(390,350,'State directory and backups (disk)',15,700,c['srv'])
  for i,t_ in enumerate(['conversations, files, tasks, memory, audit log','token hashes; secrets, sign-ins in plain text (0600)','engine transcripts in each OS user\'s home','disk encryption, e.g. EBS; backups on the disk']):
    text(390,370+i*17,t_,12,500,c['ink'])
  # member OS users
  box(352,458,390,96,c['mem'],c['memf'],12,'7 5',2)
  text(368,482,"A member's own OS user (optional, one per member)",14,700,c['mem'])
  for j,t_ in enumerate(['their agents, terminals, apps, files and sign-ins;',"they cannot read the office's or other members' files;","the office's OS user can still read and act as them"]):
    text(368,503+j*17,t_,12,500,c['ink'])
  # below standard
  box(352,570,390,122,c['low'],c['lowf'],12,None,2)
  text(368,594,'Agents below Standard',14,700,c['low'])
  for j,t_ in enumerate(["run as their member's OS user; a tool limit, not an OS user:",'no shell; reach the office only through a limited token;','Folder and Web: files only in their own folder;','Web: also the web']):
    text(368,615+j*17,t_,12,500,c['ink'])
  outs=[('Mail, pager, chat bridges',['only when turned on','bridges: messages in and out']),('GitHub',['release check and updates','the owner applies each update']),('cloud.isomux.com',['Enterprise only:','office id and seat count']),('APIs that a secret lists',['the value goes only there']),('Model provider',['Bedrock, Vertex, Anthropic, OpenAI,','OpenCode providers; speech (OpenAI)']),('The web',["agents' shells and web tools;",'below Standard: Web only']),('Engine vendors',['Claude WebFetch check, sign-in,','Codex updates, OpenCode catalog'])]
  ys=[]
  for i,(t1,ls) in enumerate(outs):
    y=84+i*88; ys.append(y+38)
    box(800,y,236,76,c['out'],c['outf'],10,sw=1.5)
    text(918,y+26 if len(ls)>1 else y+32,t1,14,700,c['out'],'middle')
    for j,l in enumerate(ls): text(918,(y+46 if len(ls)>1 else y+54)+j*18,l,12,500,c['ink'],'middle')
  for k,sy in enumerate([150,170,190]): arrow(722,sy,798,ys[k],both=(k==0))
  arrow(722,295,798,ys[3])
  # agents bus: every agent box feeds the model provider and the web
  bx=756
  for sy,x0 in [(236,722),(506,742),(631,742)]:
    a(f'<line x1="{x0}" y1="{sy}" x2="{bx}" y2="{sy}" stroke="{c["mute"]}" stroke-width="1.8"/>')
  a(f'<line x1="{bx}" y1="236" x2="{bx}" y2="{ys[6]}" stroke="{c["mute"]}" stroke-width="1.8"/>')
  arrow(bx,ys[4],798,ys[4]); arrow(bx,ys[5],798,ys[5]); arrow(bx,ys[6],798,ys[6])
  a('</svg>')
  return '\n'.join(o)
out=sys.argv[1]
open(out+'/security-architecture.svg','w').write(svg('light'))
open(out+'/security-architecture-dark.svg','w').write(svg('dark'))
