const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('@userface/engine/font-source');
const userface = require('@userface/engine/userface-contract');
const legacy = require('@userface/engine/face-contract');
const empty = { glyph: 0, layer: 0 };

test('both component spellings use the same decoder, not a font document', () => {
  assert.equal(legacy.decodeFaceJsonContract, userface.decodeUserfaceJsonContract);
  for (const schema of ['face', 'userface']) {
    const doc = { schema, 'schema-version': 1, root: { type: 'Button', props: { text: 'Ok' } } };
    const input = userface.decodeUserfaceJsonContract(JSON.stringify(doc));
    assert.equal(userface.resolveUserfaceJsonPreviewProps({}, input).text, 'Ok');
  }
  assert.equal(userface.normalizeUserfaceJsonContract(api.newFont('Draft')), null);
  const names = userface.getComponentUserfaceJsonFileNames('Card');
  assert.deepEqual(names.slice(0, 2), ['Card.userface.json', 'userface.json']);
  assert.ok(names.includes('Card.face.json') && names.includes('face.json'));
});

for (const version of [2,3,4]) test('Glyphs '+version+' preserves fields and edits one layer', () => {
  const shape = version === 2 ? 'paths = ({closed=1; nodes=("0 0 LINE","50 0 OFFCURVE","50 100 OFFCURVE","100 100 CURVE SMOOTH");});'
    : 'shapes=({closed=1; nodes=((0,0,l),(50,0,o),(50,100,o),(100,100,cs,{custom=abc;}));});';
  const file = '{'+(version === 2 ? '' : '.formatVersion='+version+';')+
    'familyName="T\\U00e9st";userData={key=<ca fe>;};fontMaster=({id=M;});kerning={M={A={A=-3;};};};glyphs=({glyphname=A;unicode='+
    (version===2?'0041':'65')+';layers=({layerId=M;width=550;'+shape+'});});}';
  const original = api.openFont(file, 'a.glyphs');
  assert.equal(original.font.familyName,'Tést');
  assert.deepEqual(api.unicodeValues(original.font,original.font.glyphs[0]),[65]);
  const edit=(doc, command, glyph=0)=>api.editFont(doc,{glyph,layer:0},command);
  const read=doc=>api.readLayer(doc.font.glyphs[0].layers[0]);
  let doc = edit(original,{kind:'moveNode',shape:0,index:3,at:{x:120,y:100}});
  assert.equal(read(original).shapes[0].nodes[3].x,100);
  if(version !== 2) assert.equal(read(doc).shapes[0].data.nodes[3][3].custom,'abc');
  assert.equal(read(original).shapes[0].nodes[2].x, 50);
  assert.match(api.outlinePath(read(doc).shapes[0]),/C50 0 70 100 120 100/);
  doc=edit(doc,{kind:'anchor',name:'top',at:{x:100,y:400}});
  doc=edit(doc,{kind:'glyph',name:'B'});
  doc=edit(doc,{kind:'component',ref:'A',at:{x:-20,y:12}},1);
  assert.throws(()=>edit(doc,{kind:'component',ref:'B',at:{x:0,y:0}}),/Circular/);
  const copy=api.openFont(JSON.stringify(doc),'demo.userface-font.json');
  assert.equal(copy.font.kerning.M.A.A,-3);
  assert.equal(copy.font.userData.key.$data,'cafe');
  assert.equal(read(copy).anchors[0].y,400);
  const render=api.drawLayer(copy.font, copy.font.glyphs[1].layers[0], api.indexFont(copy.font));
  assert.equal(render.drawing.parts[0].transform[4], -20);
  assert.deepEqual(render.issues,[]);
});
test('rejects invalid files and keeps untrusted keys inert', () => {
  assert.throws(()=>api.openFont('{glyphs=(;','bad.glyphs'), SyntaxError);
  assert.throws(()=>api.openFont('{.formatVersion=5;}','future.glyphs'));
  assert.throws(()=>api.openFont('{"schema":"userface/font","schema-version":2}','bad.json'));
  assert.throws(()=>api.readGlyphsPlist('{a=1;a=2;}'));
  assert.equal(api.readGlyphsPlist('{__proto__={a=1;};}').__proto__.a,1);
  assert.equal({}.a, undefined);
});

test('assemble a package, override and restore inherited kerning, preserve feature text and order', () => {
  const doc = api.openGlyphsPackage({
    'fontinfo.plist':'{.formatVersion=3;fontMaster=({id=M;});features=({tag=liga;});}',
    'features/liga.fea':'sub f i by fi;\n',
    'glyphs/V.glyph':'{glyphname=V;kernLeft=V;layers=({layerId=M;});}',
    'glyphs/A.glyph':'{glyphname=A;kernRight=A;layers=({layerId=M;});}',
    'order.plist':'(A,V)',
    'kerning.plist':'{kerningLTR={M={"@MMK_L_A"={"@MMK_R_V"=-90;};};};}',
    'note.md':'Hi "you" \\u\nЁ'
  });
  const read = ({font})=>api.pairValue(api.kerningTable(font,'M'), ...font.glyphs);
  assert.equal(doc.font.glyphs[0].glyphname,'A');
  assert.equal(doc.font.features[0].code,'sub f i by fi;\n');
  assert.deepEqual(read(doc),{direct:false,value:-90});
  const command = {kind:'kern',master:'M',left:'A',right:'V',value:0};
  const next=api.editFont(doc,empty,command);
  assert.deepEqual(read(next),{direct:true,value:0});
  assert.deepEqual(read(api.editFont(next,empty,{...command,value:null})), read(doc));
  const clone=api.editFont(next,empty,{kind:'master',from:'M',name:'Wide'});
  assert.equal(clone.font.glyphs[0].layers.length,2);
  assert.equal(JSON.stringify(api.openFont(api.writeGlyphs(clone),'font.glyphs')),JSON.stringify(clone));
});
test('new glyphs retain Unicode, quartic outlines render and locked points do not move',()=>{
  let doc=api.newFont('Draft');
  doc=api.editFont(doc,empty,{kind:'glyph',name:'a'});
  doc=api.editFont(doc,empty,{kind:'unicode',codes:[97,0x1d41a]});
  assert.deepEqual(api.unicodeValues(doc.font,doc.font.glyphs[0]),[97,0x1d41a]);
  const data={layerId:'regular', shapes:[{closed:0,nodes:[[0,0,'lX'],[0,50,'o'],[50,75,'o'],[100,50,'o'],[100,0,'u']]}]};
  doc.font.glyphs[0].layers=[data];
  assert.throws(()=>api.editFont(doc,empty,{kind:'moveNode',shape:0,index:0,at:{x:1,y:3}}),/locked/);
  const out=api.drawLayer(doc.font,data,api.indexFont(doc.font));
  assert.deepEqual(out.issues,[]);
  assert.match(out.drawing.path,/L100 0$/);
});

for (const version of [2,3]) test('edit segments and groups without losing fields · Glyphs '+version,()=>{
  const shape=version===2?'paths=({closed=1;nodes=("0 0 LINE","90 0 LINE","90 90 LINE");});'
    :'shapes=({closed=1;nodes=((0,0,l),(90,0,l,{keep=yes;}),(90,90,l));});';
  const file='{.formatVersion='+version+';fontMaster=({id=A;});glyphs=({glyphname=A;layers=({layerId=A;'+shape+'});});}';
  let doc=api.openFont(file,'renamed.json');
  const apply=command=>doc=api.editFont(doc,empty,command);
  const read=()=>api.readLayer(doc.font.glyphs[0].layers[0]);
  apply({kind:'curveSegment',shape:0,index:1});
  apply({kind:'splitSegment',shape:0,index:3});
  assert.equal(api.outlinePath(read().shapes[0]),'M0 0C15 0 30 0 45 0C60 0 75 0 90 0L90 90L0 0Z');
  if(version===3) assert.equal(read().shapes[0].data.nodes[6][3].keep,'yes');
  apply({kind:'splitSegment',shape:0,index:0});
  assert.equal(read().shapes[0].nodes[0].y,45);
  apply({kind:'anchor',name:'top',at:{x:50,y:700}});
  apply({kind:'renameAnchor',index:0,name:'_top'});
  apply({kind:'kernGroup',side:'right',name:'Upper'});
  assert.equal(read().anchors[0].name,'_top');
  assert.deepEqual(api.kernKeys(doc.font.glyphs[0],'left'),['A','@MMK_L_Upper']);
  assert.deepEqual(api.openFont(JSON.stringify(doc),'renamed.glyphs'),JSON.parse(JSON.stringify(doc)));
  assert.equal(JSON.stringify(api.openFont(api.writeGlyphs(doc),'without.extension')),JSON.stringify(doc));
});

for (const version of [2,3]) test('designspace, shape tools and selection v'+version,()=>{
  let doc=api.openFont('{.formatVersion='+version+';familyName=Design;fontMaster=({id=A;name=One;});glyphs=();}', 'test');
  const edit = command=>{ doc=api.editFont(doc,empty,command) };
  edit({kind:'glyph',name:'A',unicode:65});
  const read=()=>api.readLayer(doc.font.glyphs[0].layers[0]).shapes[0];
  edit({kind:'primitive',type:'ellipse',at:{x:10,y:700},to:{x:500,y:0}});
  assert.equal(read().nodes.length,12);
  const original=read().nodes;
  edit({kind:'reversePath',shape:0});
  assert.equal(read().nodes[11].type,'cs');
  edit({kind:'reversePath',shape:0});
  assert.deepEqual(read().nodes,original);
  edit({kind:'translateNodes',points:[{shape:0,index:2},{shape:0,index:1}],dx:15,dy:2});
  for (const i of [1,2,3]) assert.equal(read().nodes[i].x,original[i].x+15);
  edit({kind:'transformPath',shape:0,dx:1,dy:5,scaleX:1,scaleY:-1,degrees:90,copy:true});
  edit({kind:'duplicateGlyph',name:'A.ss01'});
  assert.equal(doc.font.glyphs[1].unicode,undefined);
  edit({kind:'master',from:'A',name:'Two'});
  assert.equal(api.coordinates(doc.font,doc.font.fontMaster[1])[0],200);
  assert.throws(()=>edit({kind:'coordinate',owner:'master',index:1,axis:0,value:100}));
  edit({kind:'coordinate',owner:'master',index:1,axis:0,value:800});
  edit({kind:'instance',name:'Medium',from:'A'});
  edit({kind:'coordinate',owner:'instance',index:0,axis:0,value:400});
  if(version===3) edit({kind:'axis',name:'Width',tag:'wdth',value:100});
  assert.equal(api.coordinates(doc.font,doc.font.instances[0],true)[0],400);
  assert.equal(JSON.stringify(api.openFont(api.writeGlyphs(doc),'roundtrip')),JSON.stringify(doc));
});

test('real curve bounds, guides, sidebearings and nested component transforms',()=>{
  assert.deepEqual(api.bearings({path:'M0 0C100 10 100 20 0 30Z',parts:[]},100),{left:0,right:25});
  assert.deepEqual(api.bearings({path:'M0 0Q100 30 0 40Z',parts:[]},100),{left:0,right:50});
  let doc=api.newFont('Bounds');
  const edit=(command,glyph=0)=>{doc=api.editFont(doc,{glyph,layer:0},command)};
  const layer=(i)=>doc.font.glyphs[i].layers[0];
  const measure=(i)=>api.bearings(api.drawLayer(doc.font,layer(i),api.indexFont(doc.font)).drawing,layer(i).width);
  edit({kind:'glyph',name:'A'});
  edit({kind:'primitive',type:'rectangle',at:{x:50,y:0},to:{x:500,y:700}});
  edit({kind:'anchor',name:'top',at:{x:300,y:700}});
  edit({kind:'bearing',side:'left',value:25});
  assert.deepEqual(measure(0),{left:25,right:100});
  assert.equal(api.readLayer(layer(0)).anchors[0].x,275);
  edit({kind:'guide',at:{x:0,y:555},angle:0});
  assert.equal(api.layerGuides(layer(0))[0].y,555);
  edit({kind:'removeGuide',index:0});
  assert.deepEqual(api.layerGuides(layer(0)),[]);
  edit({kind:'glyph',name:'acute'});
  edit({kind:'anchor',name:'_top',at:{x:10,y:15}},1);
  edit({kind:'glyph',name:'Aacute'});
  edit({kind:'component',ref:'A',at:{x:5,y:5}},2);
  edit({kind:'component',ref:'acute',at:{x:0,y:0}},2);
  assert.deepEqual(api.anchorMatches(doc.font,layer(2),api.indexFont(doc.font))[1],[{name:'top',at:{x:270,y:690}}]);
  edit({kind:'removeShape',shape:1},2);
  edit({kind:'glyph',name:'nested'});
  edit({kind:'component',ref:'Aacute',at:{x:10,y:20}},3);
  assert.deepEqual(measure(3),{left:40,right:110});
  edit({kind:'decompose',shape:0},3);
  assert.equal(api.readLayer(layer(3)).shapes[0].kind,'path');
  assert.deepEqual(measure(3),{left:40,right:110});
});

test('class kerning, mixed exceptions, batch assignment and explicit zero survive a round trip', () => {
  let doc = api.newFont('Pairs');
  doc.font.glyphs = ['T','Tcaron','o','odieresis'].map(glyphname => ({glyphname}));
  const edit = cmd => doc = api.editFont(doc, empty, cmd);
  edit({kind:'kernGroup', glyphs:[0,1], side:'right', name:'T'});
  edit({kind:'kernGroup', glyphs:[2,3], side:'left', name:'o'});
  const pair = {kind:'kern', master:'regular', left:'@MMK_L_T', right:'@MMK_R_o', value:-60};
  edit(pair);
  edit({...pair,right:'odieresis',value:-25});
  edit({...pair,left:'T',right:'odieresis',value:0});
  doc = api.openFont(api.writeGlyphs(doc),'Pairs.glyphs');
  const get = (a,b) => api.pairBinding(api.kerningTable(doc.font,'regular'), doc.font.glyphs[a], doc.font.glyphs[b]);
  assert.equal(get(0,3).value,0);
  assert.equal(get(1,3).value,-25);
  assert.equal(get(0,2).value,-60);
  edit({...pair,left:'T',right:'odieresis',value:null});
  assert.equal(get(0,3).left,'@MMK_L_T');
  assert.equal(get(0,3).value,-25);
  assert.throws(()=>edit({...pair,right:'@MMK_L_T'}));
  assert.throws(()=>edit({kind:'kernGroup',side:'left',name:'Test',glyphs:[0,100]}));
  assert.equal(doc.font.glyphs[0].kernLeft,undefined);
});
test('editable OpenType entries and settings are separate from pair groups', () => {
  let doc = api.newFont('Features');
  const edit = cmd => doc = api.editFont(doc, empty, cmd);
  edit({kind:'feature',section:'classes',index:0,tag:'Upper',code:'A B C'});
  edit({kind:'feature',section:'featurePrefixes',index:0,tag:'Languages',code:'languagesystem DFLT dflt;'});
  edit({kind:'feature',index:0,tag:'liga',code:'sub a b by ab;',disabled:true});
  edit({kind:'gridSetting',field:'gridLength',value:20});
  edit({kind:'instance',name:'Thin',from:'regular'});
  edit({kind:'instanceInfo',index:0,field:'active',value:false});
  assert.equal(doc.font.instances[0].exports,0);
  assert.equal(api.gridSettings(doc.font).gridLength,20);
  assert.equal(doc.font.features[0].disabled,1);
  assert.equal(doc.font.classes[0].name,'Upper');
  assert.equal(doc.font.featurePrefixes[0].name,'Languages');
  edit({kind:'removeFeature',section:'classes',index:0});
  assert.equal(doc.font.classes.length,0);
});

test('font properties keep translations, URL fields, old custom parameters and extension keys', () => {
  const input = api.openFont('{.formatVersion=3;fontMaster=({id=A;});glyphs=();properties=({key=designers;values=({language=DEU;value=Hans;},{language=dflt;value=Anne;custom=1;});});}', 'Example.glyphs');
  const set = (doc, field, value) => api.editFont(doc, empty, {kind:'fontProperty',field,value});
  const edited = set(set(input, 'designer','Anna'), 'licenseURL','https://example.com');
  assert.equal(api.fontProperty(input.font,'designer'),'Anne');
  assert.equal(api.fontProperty(edited.font,'designer'),'Anna');
  assert.equal(edited.font.properties[0].values[0].value,'Hans');
  assert.equal(edited.font.properties[0].values[1].custom,1);
  assert.equal(edited.font.properties[1].value,'https://example.com');
  const legacy = api.openFont('{fontMaster=({id=A;});glyphs=();customParameters=({name=license;value=Old;other=1;});}', 'V2.glyphs');
  const updated = set(legacy,'license','New');
  assert.equal(updated.font.customParameters[0].value,'New');
  assert.equal(updated.font.customParameters[0].other,1);
  assert.equal(api.fontProperty(api.openFont(api.writeGlyphs(updated),'V2.glyphs').font,'license'),'New');
  assert.throws(()=>set(input,'__proto__','bad'));
});

for (const version of [2,3]) test('linked spacing and live components in Glyphs '+version, () => {
  let doc = api.newFont('Metric');
  doc.font['.formatVersion'] = version;
  const run = (command, glyph=0) => doc = api.editFont(doc, {glyph, layer:0}, command);
  run({kind:'glyph',name:'A-cy'});
  run({kind:'primitive',type:'rectangle',at:{x:40,y:0},to:{x:500,y:700}});
  run({kind:'anchor',name:'top',at:{x:270,y:700}});
  run({kind:'glyph',name:'B'});
  run({kind:'primitive',type:'rectangle',at:{x:10,y:0},to:{x:520,y:700}},1);
  const links=()=>api.metricLinks(doc.font,doc.font.glyphs[0],doc.font.glyphs[0].layers[0]);
  const before=doc;
  run({kind:'metricKey',field:'left',key:'=B+9'});
  assert.equal(links().left.target,19);
  assert.equal(doc.font.glyphs[0][version===2?'leftMetricsKey':'metricLeft'],'=B+9');
  assert.equal(before.font.glyphs[0].layers[0].width,600);
  assert.equal(doc.font.glyphs[0].layers[0].width,579);
  assert.equal(api.readLayer(doc.font.glyphs[0].layers[0]).anchors[0].x,249);
  run({kind:'metricKey',field:'right',key:'==|B'});
  assert.equal(links().right.target,10);
  run({kind:'bearing',side:'left',value:30},1);
  assert.equal(links().right.target,30);
  run({kind:'syncMetric',field:'right'});
  assert.equal(doc.font.glyphs[0].layers[0].width,509);
  run({kind:'metricKey',field:'right',key:''});
  assert.equal(links().right,null);
  run({kind:'metricKey',field:'width',key:'=B/2'});
  assert.equal(doc.font.glyphs[0].layers[0].width,310);
  assert.throws(()=>run({kind:'metricKey',field:'left',key:'=B/0'}));
  assert.throws(()=>run({kind:'metricKey',field:'right',key:'=unknown'}));
  run({kind:'centerGlyph'});
  const layer=doc.font.glyphs[0].layers[0];
  assert.deepEqual(api.bearings(api.drawLayer(doc.font,layer,api.indexFont(doc.font)).drawing,layer.width),{left:-75,right:-75});
  run({kind:'glyph',name:'C'});
  run({kind:'component',ref:'A-cy',at:{x:40,y:100}},2);
  run({kind:'transformComponent',shape:0,dx:10,dy:-10,scaleX:-1,scaleY:2,degrees:90,copy:true},2);
  run({kind:'componentRef',shape:1,ref:'B'},2);
  assert.throws(()=>run({kind:'componentRef',shape:1,ref:'C'},2));
  const read=()=>api.readLayer(doc.font.glyphs[2].layers[0]).shapes;
  assert.equal(read()[0].ref,'A-cy');
  assert.equal(read()[1].ref,'B');
  assert.deepEqual(read()[1].matrix.map(v=>Math.round(v)||0),[0,-1,-2,0,50,90]);
  run({kind:'glyphInfo',glyphs:[0,1],tags:['base','base'],export:false,note:'Test'});
  assert.deepEqual(doc.font.glyphs[0].tags,['base']);
  assert.equal(doc.font.glyphs[1].export,0);
  assert.equal(doc.font.glyphs[2].export,undefined);
  assert.throws(()=>run({kind:'glyphInfo',glyphs:[1,42],export:true}));
  assert.equal(doc.font.glyphs[1].export,0);
  doc=api.openFont(api.writeGlyphs(doc),'metric.glyphs');
  assert.equal(links().left.target,39);
  assert.equal(read()[1].ref,'B');
});

test('queued pair edits resolve both locks and nudges against the latest master table', () => {
  let doc = api.openFont('{.formatVersion=3;fontMaster=({id=M;});glyphs=({glyphname=A;kernRight=A;},{glyphname=V;kernLeft=V;});kerningLTR={M={"@MMK_L_A"={"@MMK_R_V"=-42;};};};}', 'Pair.glyphs');
  const cmd = {kind:'kernPair', master:'M', first:0, second:1};
  const apply = patch => {doc = api.editFont(doc, empty, {...cmd,...patch})};
  const pair = () => api.pairBinding(doc.font.kerningLTR.M, ...doc.font.glyphs);
  apply({side:'left',locked:false});
  apply({delta:4});
  apply({delta:7});
  apply({side:'right',locked:false});
  apply({value:0});
  assert.equal(pair().value, 0);
  assert.equal(doc.font.kerningLTR.M.A['@MMK_R_V'], -31);
  assert.equal(doc.font.kerningLTR.M['@MMK_L_A']['@MMK_R_V'], -42);
  apply({side:'left',locked:true});
  assert.equal(pair().value, -31);
  apply({side:'left',locked:true});
  assert.equal(pair().value, -42);
  assert.throws(()=>apply({second:12,value:0}), /Missing glyph/);
  assert.throws(()=>apply({delta:Infinity}), /Invalid kerning/);
});
