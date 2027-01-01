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

test('one v1 envelope identifies plain JSON and migrates legacy sources on read', () => {
  const draft = api.newFont('Begriff');
  assert.deepEqual(userface.userfaceHeader('font'), { schema: 'userface', 'schema-version': 1, kind: 'font' });
  assert.equal(api.fontDocumentPath('type/Begriff.glyphs'), 'type/Begriff.json');
  assert.equal(api.fontDocumentPath('old.userface-font.json'), 'old.userface-font.json');
  const current = { ...draft, extra: true, font: { ...draft.font, privateField: [1, 'x'] } };
  const old = { ...current, schema: 'userface/font', kind: undefined };
  for (const source of [current, old]) {
    const json = '\uFEFF' + JSON.stringify(source);
    assert.deepEqual(userface.decodeUserfaceDocument(json), current);
    assert.deepEqual(api.openFont(json, 'Begriff.json'), current);
    assert.equal(userface.decodeUserfaceJsonContract(json), null);
    assert.equal(userface.readComponentContractCandidate(json), null);
  }
  for (const schema of ['face','userface']) {
    const component = {schema, 'schema-version': 1, root: {type:'Button'}};
    assert.deepEqual(userface.normalizeUserfaceDocument(component), {...component, ...userface.userfaceHeader('component')});
    assert.throws(() => api.openFont(JSON.stringify(component), 'Button.userface-font.json'));
  }
  for (const source of [null, [], {font:draft.font}, {...draft, 'schema-version':2}, {...draft,kind:'unknown'},
    {...draft,root:{type:'Button'}}, {...draft,font:{...draft.font,'.formatVersion':{toString:'1'}}},
    {...draft,font:{...draft.font,glyphs:[{glyphname:'A',layers:[null]}]}}]) {
    assert.equal(userface.decodeUserfaceDocument(JSON.stringify(source)),null);
  }
});

test('release checks find all affected glyphs without changing incomplete sources', () => {
  const doc = api.newFont('Draft');
  const layer = extra => ({layerId:'regular',width:500,...extra});
  doc.font.glyphs.push(
    {glyphname:'A',unicode:[65,0x1f680],layers:[layer({shapes:[{closed:0,nodes:[[0,0,'l'],[20,40,'l']]}]})]},
    {glyphname:'B',unicode:[65,'66junk',0xd800],layers:[layer({shapes:[{ref:'C'},{ref:'Unknown'}]})]},
    {glyphname:'C',layers:[layer({width:-1,shapes:[{ref:'B'}]})]},
    {glyphname:'skip',export:0,layers:[]}
  );
  const before = JSON.stringify(doc);
  assert.deepEqual(api.unicodeValues(doc.font,doc.font.glyphs[1]), [65]);
  assert.deepEqual(api.unicodeValues({},{unicode:'0041,1F680,DFFF,1G'}), [65,0x1f680]);
  const result = api.preflightFont(doc);
  assert.deepEqual(result.issues.map(i=>i.code).sort(), ['component','cycle','duplicate-unicode','open','unicode','width']);
  assert.equal(result.issues.find(i=>i.code==='open').glyph,0);
  assert.equal(JSON.stringify(doc),before);
  assert.equal(api.fontDocumentPath('Family.designspace.zip'),'Family.json');
  assert.equal(api.fontDocumentPath('Family.ufoz'),'Family.json');
});
test('preflight isolates one static master and checks interpolation topology and duplicate locations', () => {
  const doc = api.newFont('Studio');
  doc.font.fontMaster.push({id:'B',name:'Black'});
  doc.font.glyphs.push({ glyphname:'A', layers:[
    {layerId:'regular',width:600},{layerId:'B',width:600,shapes:[{closed:1,nodes:[[0,0,'l'],[50,50,'l'],[100,0,'l']]}]}
  ]});
  assert.equal(api.preflightFont(doc,{master:'regular'}).total,0);
  assert.deepEqual(api.preflightFont(doc).issues.map(i=>i.code),['location','incompatible']);
  doc.font.glyphs = Array.from({length:251},(_,i)=>({glyphname:'g'+i,layers:[]}));
  const report=api.preflightFont(doc,{master:'regular'});
  assert.equal(report.total,251);
  assert.equal(report.issues.length,200);
});

test('production metadata remains in the same source through Glyphs and JSON', () => {
  const initial = api.openFont('{.formatVersion=3;userData={other=keep;};fontMaster=({id=M;});glyphs=({glyphname=A;layers=({width=600;layerId=M;});},{glyphname=Alt;layers=({width=600;layerId=M;});});}', 'A.glyphs');
  const patch = {
    palettes: [['#336699ff']], colors: [{glyph:'A',layers:[{glyph:'Alt',index:0}]}],
    rules:[{name:'Heavy',conditions:[[{axis:'wght',min:600}]],substitutions:[{from:'A',to:'Alt'}]}],
    cvt:[0,700], prep:'SVTCA[0]',
  };
  const edit = changes => api.editFont(initial,{glyph:0,layer:0},{kind:'production',patch:changes});
  const result = edit(patch);
  assert.equal(result.font.userData.other,'keep');
  assert.equal(api.fontProduction(initial.font).rules.length,0);
  for (const source of [api.writeGlyphs(result),JSON.stringify(result)]) {
    const doc = api.openFont(source,'A.json');
    assert.deepEqual(JSON.parse(JSON.stringify(api.fontProduction(doc.font))), {...api.fontProduction(initial.font),...patch});
  }
  assert.throws(()=>edit({colors:patch.colors}),/color layer/);
  assert.throws(()=>edit({cvt:[32768]}),/control values/);
});

test('alternate layers cover all masters and intermediate layers have a unique location', () => {
  const d=api.openFont('{.formatVersion=3;fontMaster=({id=M;axesValues=(100);},{id=B;axesValues=(900);});glyphs=({glyphname=A;layers=({width=600;layerId=M;},{width=800;layerId=B;});});}', 'A.glyphs');
  const select={glyph:0,layer:0};
  const command={kind:'specialLayer',mode:'alternate',axis:'wght',value:600};
  const a=api.editFont(d,select,command);
  assert.throws(()=>api.editFont(a,select,command),/Duplicate/);
  assert.equal(d.font.glyphs[0].layers.length,2);
  assert.equal(a.font.glyphs[0].layers[3].associatedMasterId,'B');
  assert.equal(a.font.glyphs[0].layers[2].attr.axisRules[0].min,600);
  const b=api.editFont(a,select,{...command,mode:'intermediate',value:500});
  assert.deepEqual(b.font.glyphs[0].layers[4].attr.coordinates,[500]);
  assert.throws(()=>api.editFont(a,select,{kind:'removeSpecialLayer'}),/master/);
  assert.equal(api.editFont(b,{glyph:0,layer:4},{kind:'removeSpecialLayer'}).font.glyphs[0].layers.length,4);
});

test('COLR masters keep shared structure, override coordinates and duplicate by ID', () => {
  const d=api.openFont('{.formatVersion=3;fontMaster=({id=M;axesValues=(100);},{id=B;axesValues=(900);});glyphs=({glyphname=A;layers=({width=600;layerId=M;},{width=800;layerId=B;});});}', 'A.glyphs');
  const paint = { Format:4, x0:0, ColorLine:{Extend:'pad',ColorStop:[{StopOffset:0,PaletteIndex:0,Alpha:1}]} };
  const b = { master:'B', paint:{...paint,x0:100} };
  const edit = variants=>api.editFont(d,empty,{kind:'production',patch:{
    palettes:[['#336699']],paints:[{glyph:'A',paint,variants}]
  }});
  const result = api.openFont(api.writeGlyphs(edit([b])), 'A.glyphs');
  assert.deepEqual(structuredClone(api.fontProduction(result.font).paints[0].variants),[b]);
  const copy = api.editFont(result,empty,{kind:'master',from:'B',name:'Copy'});
  assert.equal(api.fontProduction(copy.font).paints[0].variants[1].paint.x0,100);
  for(const variants of [[b,b],[{...b,master:'unknown'}],[{...b,paint:{...paint,Format:6}}]]) {
    assert.throws(()=>edit(variants),/Incompatible COLR masters/);
  }
});

test('subdivision composes native movement but does not duplicate target IDs', () => {
  const d = api.openFont('{.formatVersion=3;familyName=Test;unitsPerEm=1000;fontMaster=({id=regular;name=Regular;});glyphs=({glyphname=A;layers=({width=600;layerId=regular;shapes=({closed=1;nodes=((0,0,l,{ufPoint=0;}),(400,0,l,{ufPoint=1;}),(300,500,l,{ufPoint=2;}));});});});}', 'Test.glyphs');
  const split = doc => api.editFont(doc, empty, {kind:'splitSegment',shape:0,index:1});
  const result = api.openFont(api.writeGlyphs(split(split(d))), 'Test.glyphs');
  const nodes = result.font.glyphs[0].layers[0].shapes[0].nodes;
  assert.deepEqual(nodes[1][3].ufBlend, [[0,0.75],[1,0.25]]);
  assert.equal(nodes[1][3].ufPoint, undefined);
  assert.equal(nodes[3][3].ufPoint, 1);
});

test('a deleted reference follows its assigned node across edits without changing motion or duplicating on copy', () => {
  const d=api.openFont('{.formatVersion=3;fontMaster=({id=M;});glyphs=({glyphname=A;layers=({layerId=M;width=500;shapes=({closed=1;nodes=((0,0,l,{ufPoint=0;}),(400,0,l,{ufPoint=1;}),(300,500,l,{ufPoint=2;}));});});});}', 'Test.glyphs');
  const bind=(doc, target)=>api.editFont(doc,empty,{kind:'bindPoint',source:1,target});
  const shapes=doc=>doc.font.glyphs[0].layers[0].shapes;
  assert.throws(()=>bind(d,{shape:0,index:0}), /still exists/);
  const deleted=api.editFont(d,empty,{kind:'removeNode',shape:0,index:1});
  const assigned=bind(deleted,{shape:0,index:1});
  const split=api.editFont(assigned,empty,{kind:'splitSegment',shape:0,index:1});
  const restored=api.openFont(api.writeGlyphs(split),'Test.glyphs');
  assert.deepEqual({...shapes(restored)[0].nodes[2][3]},{ufPoint:2,ufTargets:[1]});
  const copy=api.editFont(restored,empty,{kind:'transformPath',shape:0,dx:50,dy:0,scaleX:1,scaleY:1,degrees:0,copy:true});
  assert.equal(shapes(copy)[1].nodes[2][3].ufTargets,undefined);
  assert.equal(shapes(bind(restored,null))[0].nodes[2][3].ufTargets,undefined);
});

for (const version of [2, 3]) test('Glyphs '+version+' group scope and reused paths survive Userface JSON and source export', () => {
  const modern = version === 3;
  const slot = modern ? 'shapes' : 'paths';
  const base = api.newFont('References');
  if (!modern) delete base.font['.formatVersion'];
  const layer = (layerId, mark = false) => ({
    layerId, width: mark ? 0 : layerId === 'L' ? 510 : 580,
    [slot]: [{ closed: 1, nodes: modern ? [[0,0,'l'],[50,700,'l'],[300,0,'l']] : ['0 0 LINE','50 700 LINE','300 0 LINE'] }],
    anchors: [{ name: mark ? '_top' : 'top', pos: mark ? [10,0] : [layerId === 'L' ? 100 : 200,700] }],
  });
  const doc = { ...base, font: { ...base.font, fontMaster: [{id:'L'}, {id:'B'}],
    glyphs: ['A','A.alt','V','acute','Aacute'].map((glyphname,i) => ({
      glyphname, layers:['L','B'].map(id => i===4 ? {layerId:id,width:540} : layer(id,i===3)),
    })) } };
  let edited = doc;
  const doEdit = (cmd, glyph = 0) => { edited = api.editFont(edited, {glyph,layer:0}, cmd); };
  doEdit({kind:'kernGroup',side:'right',name:'A',glyphs:[0,1]});
  doEdit({kind:'kernGroup',side:'left',name:'A',glyphs:[2]});
  for (const [master,value] of [['L',-40],['B',-90]]) {
    doEdit({kind:'kernPair',master,first:0,second:2,value});
    doEdit({kind:'kern',master,left:'A',right:'V',value:0});
  }
  doEdit({kind:'component',ref:'A',at:{x:0,y:0},allMasters:true,copyWidth:true},4);
  doEdit({kind:'component',ref:'acute',at:{x:0,y:0},allMasters:true,align:true},4);
  const old = edited;
  doEdit({kind:'renameKernGroup',side:'right',from:'A',name:'Upper'});
  assert.equal(api.kerningTable(old.font,'B')['@MMK_L_A']['@MMK_R_A'],-90);
  assert.throws(()=>doEdit({kind:'component',ref:'Aacute',at:{x:0,y:0}}),/Circular/);
  const reopened = api.openFont(JSON.stringify(edited),'Family.json');
  const font = api.openFont(api.writeGlyphs(reopened),'Family.glyphs').font;
  const [a,alt,v,,accent] = font.glyphs;
  assert.equal(a[modern?'kernRight':'rightKerningGroup'],'Upper');
  for(const [master,value] of [['L',-40],['B',-90]]) {
    const table=api.kerningTable(font,master);
    assert.equal(table['@MMK_L_A'],undefined);
    assert.equal(api.pairBinding(table,a,v).value,0);
    assert.equal(api.pairBinding(table,alt,v).value,value);
  }
  assert.deepEqual(accent.layers.map(l => l.width), [510,580]);
  assert.deepEqual(accent.layers.map(l => api.readLayer(l).shapes[1].matrix.slice(4)),[[90,700],[190,700]]);
  doEdit({kind:'kernGroup',side:'right',name:'Other'},2);
  assert.throws(()=>doEdit({kind:'renameKernGroup',side:'right',from:'Upper',name:'Other'}),/already exists/);
  doEdit({kind:'extractComponent',shape:0,name:'Part'});
  assert.equal(api.readLayer(edited.font.glyphs[0].layers[1]).shapes[0].ref,'Part');
  assert.equal(api.readLayer(edited.font.glyphs.at(-1).layers[0]).shapes[0].kind,'path');
  assert.equal(api.readLayer(doc.font.glyphs[0].layers[1]).shapes[0].kind,'path');
});

test('renaming a glyph’s left group respects the MMK side and never overwrites orphan rules', () => {
  const doc = api.openFont('{.formatVersion=3;fontMaster=({id=M;});glyphs=({glyphname=V;kernLeft=123;kernRight=123;layers=({layerId=M;width=500;});});}', 'V.glyphs');
  const apply = () => api.editFont(doc, empty, {kind:'renameKernGroup', side:'left', from:'123', name:'Caps'});
  doc.font.kerningLTR = {M:{'@MMK_L_123':{'@MMK_R_123':-45, V:0}}};
  doc.font.kerningRTL = {M:{'@MMK_R_123':{A:-20}}};
  const changed = apply();
  assert.equal(changed.font.glyphs[0].kernLeft,'Caps');
  assert.equal(changed.font.glyphs[0].kernRight,'123');
  assert.deepEqual(changed.font.kerningLTR.M,{'@MMK_L_123':{'@MMK_R_Caps':-45,V:0}});
  assert.deepEqual(changed.font.kerningRTL.M,{'@MMK_R_Caps':{A:-20}});
  doc.font.kerningRTL.M.A = {'@MMK_R_Caps':0};
  assert.throws(apply, /already exists/);
  assert.equal(doc.font.glyphs[0].kernLeft,'123');
  assert.equal(doc.font.kerningLTR.M['@MMK_L_123']['@MMK_R_123'],-45);
});

test('component edits fail atomically when a master is missing or has incompatible contours', () => {
  const doc = api.openFont('{.formatVersion=3;fontMaster=({id=M;},{id=B;});glyphs=({glyphname=A;layers=({layerId=M;width=610;shapes=({closed=1;nodes=((0,0,l),(100,0,l),(50,100,l));});},{layerId=B;width=650;});},{glyphname=base;layers=({layerId=M;width=500;});});}', 'A.glyphs');
  const before = JSON.stringify(doc);
  assert.throws(() => api.editFont(doc,empty,{kind:'component',ref:'base',at:{x:0,y:0},allMasters:true,copyWidth:true}),/Missing component layer/);
  assert.throws(() => api.editFont(doc,empty,{kind:'extractComponent',shape:0,name:'Part'}),/Incompatible component contours/);
  assert.equal(JSON.stringify(doc),before);
  const local = api.editFont(doc,empty,{kind:'component',ref:'base',at:{x:0,y:0},copyWidth:true});
  assert.equal(local.font.glyphs[0].layers[0].width,610);
  assert.equal(local.font.glyphs[0].layers[1].shapes,undefined);
});

for (const version of [2,3,4]) test('extract retains independently drawn master and variant contours in Glyphs '+version, () => {
  const doc = api.newFont('Parts');
  const slot = version === 2 ? 'paths' : 'shapes';
  const layers = ['L','R','I','X','Copy'].map((layerId,i) => {
    const points = [[0,0],[100+i,0],[100,100],[0,100]];
    if (i===1 || i===2) points.splice(1,0,[55,0]);
    const nodes = points.map(([x,y]) => version===2 ? x+' '+y+' LINE' : [x,y,'l',{id:'point'}]);
    return {layerId,width:600+i,[slot]:[{closed:1,nodes,attr:{key:'keep'}}],anchors:[{name:'top',pos:[300,700]}]};
  });
  layers[2].associatedMasterId='L';
  layers[2].name='{400}';
  layers[3].associatedMasterId='R';
  layers[3].name='[800]';
  if (version>=3) {
    layers[2].attr={coordinates:[400]};
    layers[3].attr={axisRules:[{min:800}]};
  }
  if (version===4) {
    layers[2].active=1;
    doc.font.kerningContext={M:{A:'class'}};
  }
  Object.assign(layers[4],{associatedMasterId:'R',name:'Backup',annotations:[{text:'note'}]});
  Object.assign(doc.font,{'.formatVersion':version,fontMaster:[{id:'L'},{id:'R'}],glyphs:[{glyphname:'A',layers}]});
  const select = {glyph:0,layer:2};
  const source = api.writeGlyphs(doc);
  assert.deepEqual(api.planComponentExtraction(doc.font,select,0).map(r=>r.options[0].compatible),[false,true,true,false,false]);
  const result = api.editFont(doc,select,{kind:'extractComponent',shape:0,name:'Part'});
  assert.equal(api.writeGlyphs(doc),source);
  const reopened = api.openFont(api.writeGlyphs(api.openFont(JSON.stringify(result),'a.json')),'b.glyphs');
  const [parent,part] = reopened.font.glyphs;
  for (const [i,layer] of parent.layers.entries()) {
    assert.equal(api.readLayer(layer).shapes[0].ref,'Part');
    const linked = api.componentLayer(part,layer);
    assert.equal(linked,part.layers[i]);
    assert.equal(linked.width,layers[i].width);
    assert.equal(linked.anchors,undefined);
    assert.equal(linked.annotations,undefined);
    assert.equal(linked.active,layers[i].active);
    assert.equal(JSON.stringify(linked.attr),JSON.stringify(layers[i].attr));
    assert.equal(JSON.stringify(linked[slot]),JSON.stringify(layers[i][slot]));
    assert.equal(api.drawingPath(api.drawLayer(reopened.font,layer,api.indexFont(reopened.font)).drawing),
      api.outlinePath(api.readLayer(layers[i]).shapes[0]));
  }
  assert.equal(api.componentLayer(part,{...parent.layers[2],layerId:'regenerated'}),part.layers[2]);
  assert.equal(parent.layers[4].annotations[0].text,'note');
  if (version===4) assert.equal(reopened.font.kerningContext.M.A,'class');
});

test('extraction requires a decision for ambiguous contours and preserves skipped layers atomically', () => {
  const rect = x => ({nodes:[[x,0,'l'],[x+20,0,'l'],[x+20,20,'l'],[x,20,'l']]});
  const doc = api.newFont('Two');
  const layers = [{layerId:'L',width:200,shapes:[rect(0),rect(70)]},
    {layerId:'R',width:210,shapes:[rect(75),rect(0)]},
    {layerId:'backup',associatedMasterId:'L',width:200,shapes:[{...rect(0),locked:1}]},
    {layerId:'draft',associatedMasterId:'R',width:210,hints:[{origin:[0,1]}],shapes:[rect(0)]}];
  doc.font.fontMaster = [{id:'L'},{id:'R'}];
  doc.font.glyphs=[{glyphname:'U',layers}];
  const before=JSON.stringify(doc);
  const extract=choices=>api.editFont(doc,empty,{kind:'extractComponent',shape:0,name:'Left',choices});
  const choices={R:1,backup:null,draft:null};
  const rows=api.planComponentExtraction(doc.font,empty,0);
  assert.equal(rows[1].match,undefined);
  assert.equal(rows[2].blocked,'locked');
  assert.equal(rows[3].blocked,'hints');
  for(const invalid of [undefined,{...choices,R:4},{...choices,unknown:0},{...choices,L:null},{...choices,backup:0},{...choices,draft:0}])
    assert.throws(()=>extract(invalid));
  const [parent,part]=extract(choices).font.glyphs;
  assert.equal(part.layers[1].shapes[0],layers[1].shapes[1]);
  assert.equal(parent.layers[1].shapes[0],layers[1].shapes[0]);
  assert.equal(parent.layers[1].shapes[1].ref,'Left');
  assert.equal(parent.layers[2],layers[2]);
  assert.equal(parent.layers[3],layers[3]);
  assert.equal(part.layers.length,2);
  assert.equal(JSON.stringify(doc),before);
});

test('component counters share the parent fill and compose nested transforms', () => {
  const root={path:'M0 0L100 0L100 100Z',parts:[{transform:[2,0,0,2,10,5],drawing:{path:'',parts:[
    {transform:[1,0,0,1,1,2],drawing:{path:'M0 0Q1 2 3 4C0 1 1 1 3 0Z',parts:[]}}]}}]};
  assert.equal(api.drawingPath(root),root.path+'M12 9Q14 13 18 17C12 11 14 11 18 9Z');
});

function studioFixture(){
 const d=api.newFont('Study');
 const shape={closed:1,nodes:[[0,0,'l'],[100,0,'l'],[100,700,'l'],[0,700,'l']]};
 const layer={shapes:[shape],width:300,layerId:'m'};
 Object.assign(d.font,{fontMaster:[{id:'m'}],glyphs:[{glyphname:'I',layers:[layer]},{glyphname:'A',layers:[{...layer,shapes:[{ref:'I'}]}]}]});
 return d;
}
const study=(d,c,selection=empty)=>api.editFont(d,selection,{kind:'studio',...c});
test('local coordinates share one evaluator for rendering, materialization and decomposition',()=>{
 for(const v of [3,4]){
 const src=studioFixture();src.font['.formatVersion']=v;
 let d=study(src,{op:'axis',name:'Stem',min:0,max:100});
 const top=d.font.glyphs[0].layers[1];top.shapes=structuredClone(top.shapes);
 top.shapes[0].nodes[1][0]=200;
 const sel={glyph:1,layer:0};
 d=study(d,{op:'piece',name:'Stem',value:25,shape:0},sel);
 const l=d.font.glyphs[1].layers[0];
 assert.match(api.drawingPath(api.drawLayer(d.font,l,api.indexFont(d.font)).drawing),/125 0/);
 const plain=api.projectFont(d.font);
 assert.equal(plain.glyphs[1].layers[0].shapes[0].nodes[1][0],125);
 assert.equal(plain.glyphs[0].layers.length,1);
 assert.equal(d.font.glyphs[0].layers.length,2);
 top.shapes[0].nodes.pop();assert.throws(()=>api.projectFont(d.font),/Incompatible/);
 }
});
test('bones measure diagonal and straight rails, reject stale bindings, preserve handles and prevent collapse',()=>{
 const d=study(studioFixture(),{op:'bones'}),l=d.font.glyphs[0].layers[0];
 assert.ok(api.bonesOf(l).bones.some(b=>b.width===100));
 const thin=api.measureStrokes({path:'M0 0L20 0L20 700L0 700Z',parts:[]});
 assert.ok(thin.length>1&&thin.every(b=>b.width===20));
 const m=api.measureStrokes({path:'M0 0L100 0L800 700L700 700Z',parts:[]});
 assert.ok(m.some(b=>Math.abs(b.width-Math.sqrt(5000))<.01));
 assert.throws(()=>study(d,{op:'weight',delta:-100}),/collapse/);
 const thick=study(d,{op:'weight',delta:20});
 assert.equal(thick.font.glyphs[0].layers[0].shapes[0].nodes[1][0],110);
 l.shapes[0].nodes[0][0]=1;
 assert.throws(()=>study(d,{op:'weight',delta:2}),/Regenerate/);
});
test('open stroke with variable nib stays editable and projects to the same closed geometry',()=>{
 const d=studioFixture(),shape=d.font.glyphs[0].layers[0].shapes[0];
 shape.closed=0;shape.nodes=[[0,0,'l'],[40,50,'o'],[60,70,'o'],[100,100,'c']];
 const live=study(study(d,{op:'ink',shape:0,ink:{...api.defaultInk,mode:'brush'}}),{op:'nib',shape:0,index:3,nib:{width:88,ratio:.3,angle:20}});
 const source=api.openFont(api.writeGlyphs(live),'live.glyphs');
 const projected=api.projectFont(source.font);
 const compiled=study(source,{op:'expand',shape:0});
 assert.deepEqual(compiled.font.glyphs[0].layers[0].shapes,projected.glyphs[0].layers[0].shapes);
 assert.ok(projected.glyphs[0].layers[0].shapes.every(p=>p.closed&&!p.ufInk));
 assert.match(api.outlinePath(api.readLayer(source.font.glyphs[0].layers[0]).shapes[0]),/Z$/);
});
test('v4 active masters, palette layers, contextual layout and native curve preservation',()=>{
 const d=studioFixture();d.font['.formatVersion']=4;
 d.font.fontMaster.push({id:'extra',active:0});
 d.font.customParameters=[{name:'Color Palettes',value:{palettes:[{colors:[[1,0,.5,1]]}]}}];
 const g=d.font.glyphs[0];
 g.layers.push({...g.layers[0],associatedMasterId:'m',layerId:'color',attr:{colorPalette:0}});
 const built=api.projectFont(study(d,{op:'context',context:"A I' A",value:-25}).font);
 assert.equal(built.fontMaster.length,1);
 assert.equal(api.fontProduction(built).palettes[0][0],'#ff0080ff');
 assert.equal(api.fontProduction(built).colors.length,1);
 assert.match(built.features[0].code,/-25/);
 for(const type of ['r','h']){
 g.layers[0].shapes[0].nodes[1][2]=type;
 assert.match(api.outlinePath(api.readLayer(g.layers[0]).shapes[0]),/C/);
 assert.ok(api.projectFont(d.font).glyphs[0].layers[0].shapes[0].nodes.some(n => n[2][0]==='c'));
 assert.equal(g.layers[0].shapes[0].nodes[1][2],type);
 }
});
test('quartic conversion preserves the native layer and bounds the degree reduction error',()=>{
 const d=studioFixture();d.font['.formatVersion']=4;
 const path=d.font.glyphs[0].layers[0].shapes[0];
 path.nodes=[[0,0,'l'],[0,100,'o'],[50,10,'o'],[100,100,'o'],[100,0,'u']];
 const updated=study(d,{op:'cubic',shape:0});
 const [active,backup]=updated.font.glyphs[0].layers;
 assert.deepEqual(backup.shapes[0],path);
 assert.equal(backup.active,0);
 assert.ok(active.shapes[0].nodes.filter(n=>n[2][0]==='c').length>=2);
 assert.equal(api.projectFont(updated.font).glyphs[0].layers.length,1);
 const curve=api.outlinePath(api.readLayer(active).shapes[0]);
 assert.match(curve,/C/);
});

test('studio edits respect locked sources and never reinterpret indexed hint targets', () => {
  const d = study(studioFixture(), { op: 'bones' });
  const [base, parent] = d.font.glyphs;
  const layer = base.layers[0], shape = layer.shapes[0];
  const before = structuredClone(shape.nodes);
  shape.locked = 1;
  assert.throws(() => study(d, { op: 'weight', delta: 20 }), /Unlock/);
  assert.deepEqual(shape.nodes, before);
  delete shape.locked;
  layer.locked = 1;
  assert.throws(() => study(d, { op: 'ink', shape: 0, ink: api.defaultInk }), /Unlock/);
  delete layer.locked;
  parent.layers[0].shapes[0].locked = 1;
  assert.throws(() => study(d, { op: 'piece', name: 'Stem', value: 5, shape: 0 }, { glyph: 1, layer: 0 }), /Unlock/);
  layer.hints = [{ target: [0, 3] }];
  assert.throws(() => study(d, { op: 'ink', shape: 0, ink: api.defaultInk }), /indexed hints/);
  shape.ufInk = api.defaultInk;
  assert.throws(() => api.projectFont(d.font), /indexed hints/);
  assert.deepEqual(layer.hints, [{ target: [0, 3] }]);
});

test('release checks always point back to the original layer even when disabled', () => {
  const d = studioFixture();
  d.font['.formatVersion'] = 4;
  const layers = d.font.glyphs[0].layers;
  layers.unshift({ layerId: 'draft', associatedMasterId: 'm', active: 0 });
  layers[1].width = -1;
  const find = code => api.preflightFont(d, { master: 'm' }).issues.find(x => x.glyph === 0 && x.code === code);
  assert.equal(find('width').layer, 1);
  layers[1].active = 0;
  assert.equal(find('layer').layer, 1);
});

test('two local axes require all four corners across JSON and Glyphs round trips', () => {
  for (const version of [3, 4]) {
    let doc = studioFixture();
    doc.font['.formatVersion'] = version;
    for (const name of ['Stem', 'Height']) doc = study(doc, { op: 'axis', name, min: 0, max: 100 });
    const layers = doc.font.glyphs[0].layers;
    assert.equal(layers.length, 4);
    for (const l of layers) {
      l.shapes = structuredClone(l.shapes);
      for (const p of l.shapes[0].nodes) {
        if (l.partSelection.Stem === 2) p[0] *= 2;
        if (l.partSelection.Height === 2) p[1] += 100;
      }
    }
    const parent = { glyph: 1, layer: 0 };
    doc = study(doc, { op: 'piece', shape: 0, name: 'Stem', value: 25 }, parent);
    doc = study(doc, { op: 'piece', shape: 0, name: 'Height', value: 70 }, parent);
    for (const f of [doc, api.openFont(JSON.stringify(doc), 'Cell.json'), api.openFont(api.writeGlyphs(doc), 'Cell.glyphs')]) {
      const g = api.projectFont(f.font).glyphs[1];
      assert.deepEqual(g.layers[0].shapes[0].nodes[2].slice(0, 2), [125, 770]);
    }
    doc.font.glyphs[0].layers.pop();
    assert.throws(() => api.projectFont(doc.font), /Missing local layer/);
  }
});

test('open and closed pens project like explicit expansion for every cap and join', () => {
  for (const mode of ['brush', 'stroke']) for (const cap of ['flat', 'square', 'round']) {
    for (const join of ['bevel', 'miter', 'round']) for (const closed of [0, 1]) {
      const doc = studioFixture();
      doc.font.glyphs[0].layers[0].shapes[0].closed = closed;
      const ink = { ...api.defaultInk, mode, cap, join, width: 45, angle: -62, ratio: 0.5 };
      const live = study(doc, { op: 'ink', shape: 0, ink });
      const d = api.openFont(api.writeGlyphs(live), 'Brush.glyphs');
      const expanded = study(d, { op: 'expand', shape: 0 });
      const paths = api.projectFont(d.font).glyphs[0].layers[0].shapes;
      assert.deepEqual(expanded.font.glyphs[0].layers[0].shapes, paths);
      assert.equal(paths.length, closed ? 2 : 1);
      assert.ok(paths.every(p => p.closed && p.nodes.length >= 3 &&
        p.nodes.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))));
      assert.equal(api.preflightFont(live, { master: 'm' }).total, 0);
    }
  }
});

test('sample converted quartics independently across small and large design spaces', () => {
  function evaluate(points, t) {
    while (points.length > 1) {
      points = points.slice(1).map((b, i) => [0, 1].map(k => points[i][k] * (1 - t) + b[k] * t));
    }
    return points[0];
  }
  for (const h of [1, 2, 4, 10, 20, 36, 51, 100, 250, 450, 730, 1550, 4000, 16000]) {
    const path = { closed: 0, nodes: [[0, 0, 'l'], [h / 2, h, 'o'], [h * 0.7, h * 0.1, 'o'],
      [h * 0.8, h, 'o'], [h, 0, 'u']] };
    const nodes = api.cubicConversion(api.readLayer({ shapes: [path] }).shapes[0]).nodes;
    // Halving a quartic scales its fourth difference by 1/16 on both halves.
    const count = (nodes.length - 1) / 3;
    for (let k = 0; k <= 1000; k++) {
      const t = k / 1000, i = Math.min(count - 1, Math.floor(t * count));
      const p = evaluate(path.nodes, t), q = evaluate(nodes.slice(i * 3, i * 3 + 4), t * count - i);
      assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) <= 0.125);
    }
  }
});

const splineEdit = (doc, change) => api.editFont(doc, empty, {kind:'spline', shape:0, ...change});
const splineLayer = (doc) => doc.font.glyphs[0].layers[0];
const splinePath = (doc) => api.readLayer(splineLayer(doc)).shapes[0];
test('closed Hobby seam, open New Spiral reference and distinct join modes', () => {
  const d = studioFixture();
  const s = splineLayer(d).shapes[0];
  s.nodes = [[100,0,'hs'], [0,100,'hs'],[-100,0,'hs'],[0,-100,'hs']];
  const spans = api.splineSpans(splinePath(d));
  assert.equal(spans.length,4);
  const c = spans.find(s=>s.to===1).curves[0];
  const arm = (Math.sqrt(2)-1)*400/3;
  assert.ok(Math.abs(c[1].y-arm) < 1e-8 && Math.abs(c[2].x-arm) < 1e-8);
  const before=api.outlinePath(splinePath(d));
  const tighter=splineEdit(d,{op:'knot',index:0,settings:{tension:1.75}});
  assert.notEqual(api.outlinePath(splinePath(tighter)),before);
  s.closed=0;
  s.nodes = [[20,40,'l'],[70,215,'rs'],[248,330,'rs'],[373,181,'rs'],[314,1,'rs']];
  // Reference TwoParamSpline( ... ) with 70 iterations, upstream 1a0fd3d.
  const expected = [[21.9687041,101.3150844],[38.6145001,162.1298596],[106.7219001,276.8595217],[172.237502,342.3563963],[317.0988638,318.7304014],[363.7388931,247.7533681],[382.0311033,115.9044805],[356.1914624,49.9630411]];
  api.splineSpans(splinePath(d)).flatMap(s=>s.curves[0].slice(1,3)).forEach(({x,y},i)=>{
    assert.ok(Math.hypot(x-expected[i][0],y-expected[i][1]) < 1e-6);
  });
  assert.equal(new Set(['s','t','corner'].map(join=>api.outlinePath(splinePath(splineEdit(d,{op:'knot',join,index:2}))))).size,3);
});
test('native edit, knot insertion, pinned direction, serialization and non-destructive release',()=>{
  for (const type of ['h','r']) {
    let d=studioFixture();
    const s=splineLayer(d).shapes[0];
    s.nodes=[[50,0,'l',{userData:{other:3}}]];
    s.closed=0;
    for(const [x,y] of [[100,50],[50,100],[0,50]]) d=splineEdit(d,{op:'append',type,at:{x,y}});
    d=splineEdit(d,{op:'close',type});
    d=splineEdit(d,{op:'knot',index:0,settings:{direction:0,...(type==='h'?{tension:1.4}:{})}});
    const span=api.splineSpans(splinePath(d)).find(s=>s.to===0);
    const middle=api.splinePoint(span,.33);
    let next=splineEdit(d,{op:'insert',index:0,t:.33});
    assert.equal(splinePath(next).nodes.length,5);
    assert.ok(Math.abs(splinePath(next).nodes[4].x-middle.x)<1e-7);
    next=api.editFont(next,empty,{kind:'removeNode',shape:0,index:4});
    assert.deepEqual(splinePath(next).nodes,splinePath(d).nodes);
    assert.equal(splinePath(splineEdit(d,{op:'open',index:1})).closed,false);
    const reverse = api.editFont(d,empty,{kind:'reversePath',shape:0});
    const old = splineLayer(reverse).shapes[0].nodes.find(n=>n[0]===50&&n[1]===0);
    assert.equal(Math.abs(api.knotSettings(old).direction),180);
    const json=JSON.stringify(d);
    for(const source of [json,api.writeGlyphs(d)]) {
      const loaded = api.openFont(source,'Design.json');
      assert.equal(loaded.font['.formatVersion'],4);
      assert.deepEqual(JSON.parse(JSON.stringify(splineLayer(loaded))),JSON.parse(JSON.stringify(splineLayer(d))));
      assert.equal(api.outlinePath(splinePath(loaded)),api.outlinePath(splinePath(d)));
    }
    const projected=api.projectFont(d.font).glyphs[0].layers[0].shapes[0];
    assert.ok(projected.nodes.every(n=>/^[oc]/.test(n[2])));
    assert.equal(projected.nodes[0][3].userData.other,3);
    assert.equal(JSON.stringify(d),json);
    assert.throws(()=>splineEdit(d,{op:'knot',index:0,settings:{tension:-1}}),/tension/);
    assert.throws(()=>api.editFont(d,empty,{kind:'moveNode',shape:0,index:0,at:{x:100,y:50}}),/Invalid spline/);
  }
});
test('atomic conversion across masters, zero-length straight spacer, backup and variable topology',()=>{
  const d=studioFixture(), l=splineLayer(d), g=d.font.glyphs[0];
  d.font.fontMaster.push({id:'m2'});
  l.shapes[0].nodes=[[0,0,'l'],[0,0,'ls'],[0,40,'o'],[40,50,'o'],[50,50,'cs'],[75,50,'o'],[100,40,'o'],[100,0,'c']];
  g.layers.push({...structuredClone(l),layerId:'m2'});
  const both={op:'convert',type:'r',allMasters:true};
  const source=JSON.stringify(d);
  const converted=splineEdit(d,both);
  assert.equal(JSON.stringify(d),source);
  assert.equal(converted.font.glyphs[0].layers.length,4);
  assert.deepEqual(converted.font.glyphs[0].layers[2].shapes,l.shapes);
  assert.deepEqual(splinePath(converted).nodes.map(n=>n.type),['l','ls','rs','r']);
  const pinned=splineEdit(converted,{op:'knot',index:2,settings:{direction:7}});
  const release=api.projectFont(pinned.font).glyphs[0].layers;
  assert.equal(release.length,2);
  assert.equal(release[0].shapes[0].nodes.length,release[1].shapes[0].nodes.length);
  g.layers[1].shapes[0].nodes[2][2]='oX';
  assert.throws(()=>splineEdit(d,both),/locked/);
  g.layers[1].shapes[0].nodes.pop();
  assert.throws(()=>splineEdit(d,both),/Incompatible/);
  assert.equal(g.layers.length,2);
});
