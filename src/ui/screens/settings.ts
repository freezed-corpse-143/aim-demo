import type { CrosshairPreset, MusicLibraryView, Preferences, RoundParams, Settings, VNode } from '../../model/types';
import { h } from '../dom';

export interface SettingsModel {
  section: number;
  settings: Settings;
  training: RoundParams;
  preferences: Preferences;
  crosshair: CrosshairPreset;
  crosshairOptions: {id: string; name: string}[];
  crosshairCode: string;
  hitSoundOptions: {id: string; name: string}[];
  audioNotice: string;
  storedRounds: number;
  historyKb: number;
  leadMs: number;
  beats: number[];
  peaks: number[];
  message: string;
  busy: boolean;
  music?: MusicLibraryView;
  conflict?: boolean;
}

const names = ['输入','准星','背景','靶点','生成策略','音效','进行','数据与关于'];
const subtitles = [
  '调整鼠标移动方式，校准后可跨设备比较训练表现。', '调整训练中的实际尺寸，右侧预览会同步更新。',
  '选择训练画布和背景音乐。音乐也可用于节奏训练。', '在训练背景上查看靶点，半径与训练准备页同步。',
  '让命中落在鼓点上。系统会根据你的平均命中耗时提前出靶。', '播放背景音乐时，命中会触发所选音乐反馈（回声切片或短时增强）。没有配乐或音乐静音时，使用所选命中音。',
  '设置单局时长、连续局数与背景音乐循环策略。',
  '管理本地配置和训练记录。清空数据需要单独确认。',
];
const icons = [
  'M6 9V7C6 0 18 0 18 7V16C18 24 6 24 6 16Z M12 6V10',
  'M12 1V7 M12 17V23 M1 12H7 M17 12H23 M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12Z',
  'M2 4H22V20H2Z M2 17L8 11L13 16L17 12L22 17 M17 8A1 1 0 1 1 15 8A1 1 0 1 1 17 8Z',
  'M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12 M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12 M12 12H12.1',
  'M1 13H6L9 4L14 20L17 10L19 13H23', 'M2 9H7L12 5V19L7 15H2Z M16 8Q20 12 16 16 M19 4Q26 12 19 20',
  'M12 2A10 10 0 1 1 2 12 M12 6V12L16 14 M20 4V9H15',
  'M3 6C3 1 21 1 21 6C21 11 3 11 3 6V18C3 23 21 23 21 18V6 M3 12C3 17 21 17 21 12',
];
const action = (label: string, id: string, disabled = false) => h('button', { type:'button', 'data-action':id, disabled }, label);
const row = (label:string, ...controls:VNode[]) => h('div',{class:'pref-row'},h('span',{},label),...controls);
// Set range bounds before value: otherwise the browser rounds decimals using step=1.
const input = (key:string, type:string, value:string|number, bounds = {}) => h('input',{ 'data-field':key, type, ...bounds, value });
const toggle = (label:string, key:string, checked:boolean) => row(label,h('input',{type:'checkbox','aria-label':label,'data-field':key,checked}));
const number = (label:string,key:string,value:number,min:number,max:number,required=false) => row(label,input(key,'number',value,{min,max,required,'aria-label':label}));
const color = (label:string,key:string,value:string) => row(label,h('label',{class:'pref-color'},h('output',{},value),input(key,'color',value,{'aria-label':label})));
const slider = (label:string,key:string,value:number,min:number,max:number,step:number,suffix='') => row(label,
  input(key,'range',value,{min,max,step,'aria-label':label,'data-unit':suffix}),h('output',{},suffix==='%'?`${Math.round(value*100)}%`:`${value}${suffix}`));
const select = (label:string,key:string,value:string,options:string[][]) => row(label,h('select',{'data-field':key,'aria-label':label},
  ...options.map(([id,name])=>h('option',{value:id,selected:id===value},name))));
const file = (label:string,hook:string,accept:string,button:string,remove?:string) => row(label,
  ...(remove?[action('移除',remove)]:[]),h('label',{class:'pref-file'},button,h('input',{type:'file',accept,'data-hook':hook,'aria-label':button})));
const note = (title:string,...lines:(VNode|string)[]) => h('div',{class:'pref-note'},h('strong',{},title),...lines.map(l=>h('div',{},l)));
const preview = (title:string,...content:VNode[]) => h('div',{class:'pref-preview'},h('strong',{},title),...content);

function crosshairLines(c: CrosshairPreset) {
  const fields = [
    ['lengthPx','长度',1,40], ['thicknessPx','线宽',1,10],
    ['offsetPx','间隙',0,40], ['opacity','不透明度',0,1],
  ] as const;
  return h('div',{class:'pref-lines'},
    h('strong',{},'十字线'), ...fields.map(([,name]) => h('span',{},name)),
    ...(['inner','outer'] as const).flatMap(group => {
      const label = group === 'inner' ? '内线' : '外线';
      const line = c[group];
      return [
        h('label',{},input(`${group}.visible`,'checkbox','1',{checked:line.visible}),label),
        ...fields.map(([key,name,min,max]) => input(`${group}.${key}`,'number',line[key],
          {min,max,step:'any',required:true,'aria-label':label+name,disabled:!line.visible})),
      ];
    }));
}

function trailFields(p: Preferences): VNode[] {
  if (!p.trail) return [];
  const explain = p.trailMode==='length' ? '保留最近一段移动路径，停下后不会消失。'
    : p.trailMode==='time' ? '只保留最近一段时间的轨迹，停下后逐渐消失。'
    : '从开局位置起画，命中后从命中点重新开始。空点或漏球不会清除轨迹。';
  return [
    select('轨迹存活','trailMode',p.trailMode,[['hit','每次命中重新起笔'],['length','固定路径长度'],['time','固定时间']]),
    ...(p.trailMode==='length'?[number('路径长度 (px)','trailLengthPx',p.trailLengthPx,1,10000,true)]:[]),
    ...(p.trailMode==='time'?[number('存活时长 (ms)','trailLengthMs',p.trailLengthMs,50,5000,true)]:[]),
    note('轨迹存活说明',explain),
  ];
}

function duration(ms:number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2,'0')}`;
}

function musicPanel(m:SettingsModel, state:MusicLibraryView): [VNode[],VNode,VNode] {
  const {library, currentId, currentName, ready, loading, error} = state;
  const {musicId:id, musicName:name} = m.preferences;
  const selected = library?.tracks.find(t => `library:${t.id}` === id);
  const changed = id !== currentId;
  // 本地导入在保存前只存在于草稿，列表里补一行待保存项，避免看起来像空库或导入丢失。
  const pending = !!(library && changed && ready && id.startsWith('library:') && name && !selected);
  const fields = [
    file(`全部曲目  ${library ? library.tracks.length + (pending ? 1 : 0) : '—'}`, 'background-music', '.mp3,.ogg,.wav,.m4a', '导入本地音乐'),
    h('div',{class:'library-tracks'}, ...(library?.tracks ?? []).map(t => {
      const key = `library:${t.id}`;
      const status = t.analysis?.status ?? (key === id && ready ? (m.beats.length ? 'rhythm' : 'background') : null);
      const detail = key === id && ready ? `${duration(t.durationMs)}  /  ${t.format.toUpperCase()}  ·  ${state.cached ? '已缓存拍谱' : '本机分析'}`
        : `${duration(t.durationMs)}  /  ${t.format.toUpperCase()}`;
      return h('button',{'data-action':'music-pick','data-id':t.id,'aria-pressed':String(id===key)},
        h('span',{},h('strong',{},t.displayName),h('small',{},detail)),
        h('small',{},status==='rhythm'?'可跟拍':status==='background'?'仅背景':'待分析'),
        h('b',{},key===currentId?'当前使用':key===id?'待保存':'选择 →'));
    }), ...(pending ? [h('button',{type:'button',disabled:true,'aria-pressed':'true'},
      h('span',{},h('strong',{},name),h('small',{},`${duration(state.durationMs)}  /  待保存 · 保存后入库`)),
      h('small',{},m.beats.length?'可跟拍':'仅背景'),
      h('b',{},'待保存'))] : [])),
  ];
  if (library?.tracks.length===0 && !pending) fields.push(note('本机音乐库还是空的','从电脑选择音乐，保存后即可在这里找到它。'));
  if (error) fields.push(note(error,action('重试','music-retry')));
  else if (loading) fields.push(h('p',{role:'status'},'正在读取音乐…'));
  fields.push(h('p',{class:'library-path'},library ? `保存位置　${library.location}` : '仅保存在这台电脑',
    h('br',{}),'MP3、WAV、OGG、M4A · 单曲最多 64 MiB，最长 15 分钟'));
  const card = h('div',{class:'library-card'},
    h('span',{},state.playing?'正在试听':changed?'待保存':'当前使用'),
    h('strong',{},id?name:changed?'移除背景音乐？':'无背景音乐'),
    h('span',{},!id ? '移除只解除选用，不删除音乐文件。' : ready ?
      `${duration(state.durationMs)}  ·  ${m.beats.length ? `约 ${Math.round(state.bpm)} BPM · ${m.beats.length} 个鼓点` : '未检测到可靠鼓点，仅作背景音乐'}` : '尚未就绪'),
    h('div',{class:'pref-wave'},...state.waveform.map(v=>h('i',{style:`--peak:${v}`}))));
  const controls:VNode[] = [];
  if (ready && id) controls.push(action(state.playing?'暂停试听':'试听歌曲','music-listen',loading));
  if (id && !changed) controls.push(action('移除背景音乐','remove-music',loading));
  if (state.migrating) controls.push(action('迁入本机库','music-migrate',loading || !ready));
  if (selected && changed) controls.push(action('从库中删除','music-delete',loading));
  return [fields,card,h('div',{},h('div',{class:'library-controls'},...controls),
    note('当前使用',currentName || '无背景音乐',h('strong',{},'待保存'),
      changed ? name || '移除背景音乐' : '无更改'))];
}

function panel(m:SettingsModel): [VNode[],VNode,VNode] {
  const {settings:s,preferences:p,training:t,crosshair:c}=m;
  const cal=s.calibration;
  switch(m.section) {
    case 0: return [[
      slider('灵敏度','sensitivity',s.sensitivity,0.05,5,0.01),number('鼠标 DPI','dpi',s.dpi,100,32000),
      toggle('反转 Y 轴','invertY',s.invertY),toggle('优先使用原始输入','rawInput',p.rawInput),
      row('鼠标校准',action(cal?'重新校准':'开始校准','calibrate')),
    ],preview('鼠标校准',h('div',{class:'pref-mouse'}),h('span',{},'向右匀速移动鼠标')),
    cal?note('已校准',`${cal.pxPer360} px/360° · 估算 ${cal.cmPer360Estimate?.toFixed(1) ?? '—'} cm/360°`,`偏差 ${cal.quality.spreadPct.toFixed(1)}%`):note('校准提示','沿水平方向移动鼠标，完成三次测量。','更换鼠标或 DPI 后，建议重新校准。')];
    case 1: return [[
      select('准星预设','crosshairId',s.crosshairId,m.crosshairOptions.map(o=>[o.id,o.name])),
      slider('准星大小','crosshairScale',s.crosshairScale??1,0.25,4,0.05,'×'),
      crosshairLines(c),
      slider('描边粗细','outline',c.outline.enabled?c.outline.thicknessPx:0,0,10,1,' px'),
      row('VALORANT 主准星代码',h('textarea',{'data-hook':'crosshair-code','aria-label':'VALORANT 主准星代码',placeholder:'粘贴代码，自动预览',maxlength:4096},m.crosshairCode)),
    ],preview('准星预览',h('canvas',{'data-hook':'crosshair-preview'}),h('label',{class:'pref-swatch'},'颜色',input('color','color',c.color,{'aria-label':'准星颜色'}))),
    note('训练对比度',h('span',{'data-hud':'crosshair-scale'}),'训练时添加反差边缘，预览倍率不影响训练。',h('span',{'data-hud':'crosshair'}))];
    case 2:
      if (m.music) return musicPanel(m,m.music);
      return [[color('背景色','background',p.background),file('背景图片','background-image','image/png,image/jpeg,image/webp',p.imageId?'更换图片':'选择图片',p.imageId?'remove-image':undefined),
      slider('背景亮度','brightness',p.brightness,0,1,0.01,'%'),
      row('背景音乐',action('从本机库选择','music-open'),h('label',{class:'pref-file'},'导入本地音乐',
        h('input',{type:'file',accept:'.mp3,.wav,.ogg,.m4a','data-hook':'background-music','aria-label':'导入本地音乐'}))),
      slider('音乐音量','musicVolume',p.musicVolume,0,1,0.01,'%'),
      toggle('静音背景音乐','musicMuted',s.audio.musicMuted)],
      preview('训练预览',h('canvas',{'data-hook':'training-preview'})),note('背景音乐',p.musicName||'未选择音乐',
        ...(p.musicId ? [action('移除背景音乐','remove-music')] : []),
        h('button',{'data-section':4},'前往生成策略，设置跟随鼓点出靶 →'))];
    case 3: return [[color('靶点颜色','targetColor',p.targetColor),slider('靶点半径','radiusPx',t.radiusPx,2,40,1,' px'),
      select('靶点外观','hollow',String(p.hollow),[['false','实心圆'],['true','空心圆']]),toggle('命中标记','marker',p.marker),
      toggle('显示移动轨迹','trail',p.trail),
      ...trailFields(p)],
      preview('靶点预览',h('canvas',{'data-hook':'training-preview'})),note('命中范围',h('span',{'data-hud':'diameter'},`直径 ${t.radiusPx*2} px，圆内均可命中。`),'靶点颜色可独立于准星颜色调整。',
        '移动轨迹只在准星移动时绘制，不参与命中判定。')];
    case 4: {
      const music=p.mode==='music';
      const lead=p.leadMs||m.leadMs;
      const timing = music ? [select('生成频率','beatStep',String(p.beatStep),[1,2,3,4,5,6,7,8].map(i=>[String(i),`每 ${i} 拍生成 1 个`])),
        select('生成时刻','leadMode',p.leadMs?'manual':'auto',[['auto',`自动 · 鼓点前 ${m.leadMs} ms`],['manual','手动设置提前量']]),
        ...(p.leadMs?[number('提前量 (ms)','leadMs',p.leadMs,1,2000)]:[]),
        select('靶点存活','aliveMode',p.aliveMode,[['time','固定时长'],['count','保持数量（FIFO）'],['sticky','一直存活']]),
        ...(p.aliveMode==='time'?[number('存活时长 (ms)','aliveMs',p.aliveMs,200,10000)]:[]),
        ...(p.aliveMode==='count'?[number('同屏靶点数','aliveLimit',p.aliveLimit,1,20)]:[])]:[
        ...(p.mode==='interval'?[number('生成间隔 (ms)','intervalMs',p.intervalMs,100,10000)]:[]),
        slider(p.mode==='interval'?'首次生成延迟':'命中后延迟','refreshDelayMs',t.refreshDelayMs,0,300,5,' ms')];
      return [[select('生成模式','mode',p.mode,[['afterHit','命中后刷新'],['interval','固定间隔'],['music','跟随音乐鼓点']]),...timing,
        select('位置策略','position',p.position,[['uniform','默认随机（区域内）'],['circle','范围随机（中心圆内）'],['x','限制 X 坐标变化'],['y','限制 Y 坐标变化'],['distance','限制与上一靶距离'],['center','画布中心（固定）']]),
        ...(p.position!=='center'?[row('生成区域（宽 × 高）',...(['areaW','areaH'] as const).map(k=>input(k,'number',Math.round(t[k]*100),{min:20,max:100,'aria-label':k==='areaW'?'宽度 %':'高度 %'})),h('span',{},'%'))]:[]),
        ...(p.position==='circle'?[number('中心圆半径 (px)','positionRadiusPx',p.positionRadiusPx,0,10000,true)]:[]),
        ...(p.position==='x'?[number('相邻 X 坐标最大变化 (px)','positionThresholdPx',p.positionThresholdPx,0,10000,true)]:[]),
        ...(p.position==='y'?[number('相邻 Y 坐标最大变化 (px)','positionThresholdPx',p.positionThresholdPx,0,10000,true)]:[]),
        ...(p.position==='distance'?[number('相邻靶最大距离 (px)','positionThresholdPx',p.positionThresholdPx,0,10000,true)]:[])],
        music?preview('节奏预览',m.beats.length?h('div',{class:'pref-wave'},...m.peaks.map(v=>h('i',{style:`--peak:${v}`})),h('b',{},'出靶'),h('b',{},'鼓点')):h('span',{},'尚未检测到鼓点'),h('span',{},`提前 ${lead} ms`)):
        preview('生成区域',h('div',{class:'pref-region',style:`--area-w:${t.areaW};--area-h:${t.areaH};--target-color:${p.targetColor}`},h('i'))),
        music?note(`${p.leadMs?'手动':'自动'}提前量 · ${lead} ms`,p.musicName?`${p.musicName} · ${m.beats.length} 个鼓点`:'请先在背景中保存音乐。',action('选择音乐 →','music-open'),'自动模式根据个人平均命中耗时调整。'):note('出靶规则',p.mode==='interval'?'下一靶出现时，未命中的旧靶计为漏球。':'命中后按设定延迟刷新，空枪不刷新。',
          ...(p.position==='circle'?['中心圆在生成区域中心，半径按 CSS px 计；超过区域半宽或半高时自动收窄，点始终落在生成区域内。']:[]),
          ...(['x','y','distance'].includes(p.position)?['相邻限制按生成顺序与上一靶比较（即使上一靶已命中、过期或被替换）；每局开始或重开后的首靶不受限制，阈值 0 表示对应坐标或位置不变。']:[]),
          '在「背景」中添加音乐即可设置节奏训练。')];
    }
    case 5: return [[slider('主音量','volume',s.audio.masterVolume,0,1,0.01,'%'),slider('命中音量','hitVolume',s.audio.hitVolume,0,1,0.01,'%'),
      select('回声策略','echoStrategy',p.echoStrategy,[['slice','回声切片（重放拍点）'],['boost','短时增强（放大背景音乐）']]),
      ...(p.echoStrategy==='boost'?[
        number('短时增强增益 (dB)','echoBoostDb',p.echoBoostDb,0,12,true),
        number('短时增强时长 (ms)','echoBoostMs',p.echoBoostMs,50,400,true),
      ]:[]),
      select('命中音','hitSoundPackId',s.hitSoundPackId,m.hitSoundOptions.map(o=>[o.id,o.name])),
      row('自定义单段命中音',action('选择文件','import-hit-sound'),h('input',{hidden:true,type:'file',accept:'audio/*','data-hook':'hit-sound-file'})),
      row('自定义五段命中音',action('选择五段','import-kill-sequence'),h('input',{hidden:true,type:'file',multiple:true,accept:'audio/*','data-hook':'kill-sequence-files'})),
      toggle('静音命中音','hitMuted',s.audio.hitMuted),toggle('全部静音','muted',s.audio.muted)],
      preview('命中音试听',h('canvas',{'data-hook':'sample-wave','aria-label':'命中音波形'}),
        h('div',{class:'pref-sounds'},...[0,1,2,3,4].map(i=>h('button',{'data-action':'preview-sound','data-index':i},`▶ 0${i+1}`))),
        h('span',{'data-hud':'audio'},m.audioNotice)),
      note('命中音试听与音量','试听只播放所选音效。五段音效按命中顺序循环，空枪不推进。',
        '文件名需含 Kill 1 至 Kill 5，单文件 ≤ 3 MB。',
        '命中音乐反馈：回声切片从最近可用拍点中选起音，弱音会适当增强；短时增强在命中瞬间放大一段背景音乐后恢复原音量，受削波余量限制。',
        '命中音量同时控制回声强度与短时增强幅度；命中音静音或命中音量为 0 时两者均不生效。')];
    case 6: {
      const summary = p.playPolicy === 'fixed' ? `固定时间 · ${t.durationSec} 秒`
        : p.playPolicy === 'rounds' ? `同曲 ${p.playRounds} 局 · 每局整曲时长`
        : p.playPolicy === 'endless-single' ? `单曲循环 · 每局整曲时长`
        : `列表循环 · 每局各自曲目时长`;
      return [[
        select('进行策略','playPolicy',p.playPolicy,[
          ['fixed','固定时间（单局，可调时长）'],
          ['rounds','x 局同一背景音乐'],
          ['endless-single','一直单曲循环同一背景音乐（等待退出）'],
          ['endless-list','一直列表循环背景音乐'],
        ]),
        ...(p.playPolicy === 'fixed' ? [number('单局时长 (s)','durationSec',t.durationSec,10,300,true)] : []),
        ...(p.playPolicy === 'rounds' ? [number('同曲局数 x','playRounds',p.playRounds,1,50,true)] : []),
      ], h('div', { class: 'pref-preview' }, h('strong', {}, summary),
        h('div', {}, p.musicId ? `背景音乐：${p.musicName}` : '未选择背景音乐')),
        note('进行策略说明',
          '固定时间：按单局时长完成一局后结算。',
          'x 局同一背景音乐：同一首背景音乐连续完成 x 局后结算。',
          '一直单曲循环：同一首背景音乐无限连打，按 Esc → 退出本局结束。',
          '一直列表循环：按本机曲库顺序逐局轮换背景音乐并循环，按 Esc → 退出本局结束。',
          '非固定策略不使用固定训练时长：每局按当前音乐文件完整时长（列表循环按每首曲目自身时长）。',
          '非固定策略需先在「背景」中选择并保存背景音乐；保存的修改在下次会话生效。')];
    }
    default:return [[toggle('保存训练历史','saveHistory',p.saveHistory),toggle('录制训练','recordTraining',p.recordTraining),toggle('记录鼠标轨迹','logSampleHz',s.logSampleHz!==0),
      row('导出本地配置',action('导出配置','config-export')),row('从文件导入配置',action('导入配置','config-import')),row('清空全部数据',action('清空数据','clear'))],
      preview('本地存储',h('em',{},`${m.storedRounds} 局`),h('div',{},`历史记录占用 ${m.historyKb} KB`),
        h('span',{},'清空浏览器数据不会删除本机音乐库。')),note('关于 Aim Demo',`版本 ${__APP_VERSION__} · 浏览器本地训练`,'按 Esc 暂停，窗口失焦时自动暂停。',
        '录制训练：录制画面与声音，不包含页面顶部计数 HUD；每次训练最长 5 分钟，仅保存在本机。',
        '录像仅保留在当前结算页，刷新、开始下一局或退出后不保留；需在结算页手动点击「下载录像」保存。')];
  }
}

export function settingsScreen(m: SettingsModel): VNode {
  const [fields,visual,detail]=panel(m);
  const state=m.music;
  const removing=state?.currentId && !m.preferences.musicId;
  const actions = m.conflict ? [action('重新加载','music-reload'),action('保留编辑','music-keep')] :
    state ? [action('取消','music-cancel',m.busy),action(removing?'保存并移除':'保存设置','save-section',
      m.busy || state.loading || (!!m.preferences.musicId && !state.ready))] :
    [action('恢复默认','restore-section',m.busy),action('保存设置','save-section',m.busy)];
  const confirm=!!state?.confirming;
  return h('section',{'data-screen':'settings',class:'prefs'},
    h('header',{inert:confirm},h('h1',{},'设置'),h('a',{href:'#/home'},'←　返回首页')),
    h('div',{class:'pref-layout',inert:confirm},h('nav',{'aria-label':'设置分区'},...names.map((name,i)=>h('button',{'data-section':i,'aria-current':m.section===i?'page':'false',disabled:m.busy},
      h('svg',{viewBox:'0 0 24 24','aria-hidden':'true'},h('path',{d:icons[i]})),name))),
      h('main',{},h('h2',{},state?'背景  /  本机音乐库':names[m.section]),h('p',{},state?'只保存在这台电脑。保存选曲不会自动开启跟拍。':subtitles[m.section]),
        h('div',{class:'pref-content'},h('fieldset',{disabled:m.busy},...fields),h('aside',{},visual,detail)))),
    h('footer',{inert:confirm},h('span',{role:'status','data-hud':'settings'},m.conflict?'其他标签页已更改背景设置，请选择如何处理。':m.message||'仅保存当前分区，保存后立即生效。'),...actions),
    ...(confirm?[h('div',{class:'library-overlay'},h('div',{role:'dialog','aria-modal':'true','aria-labelledby':'delete-question'},
      h('h2',{id:'delete-question'},`永久删除「${m.preferences.musicName}」？`),
      h('p',{},'将删除本机库中的音频和拍谱，其他浏览器也将无法读取。不会删除原文件或训练成绩。此操作无法撤销。'),
      h('div',{class:'library-controls'},action('取消','music-dismiss',m.busy),action('永久删除','music-confirm',m.busy))))]:[]));
}
