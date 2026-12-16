import type { CrosshairPreset, LocalScriptRecord, MusicLibraryView, Preferences, RoundParams, Settings, ValidationIssue, VNode } from '../../model/types';
import type { MusicLibraryView as MusicView } from '../../model/types';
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
  music?: MusicView;
  conflict?: boolean;
  logRetention?: number;
  logExportInfo?: string;
  configText: string;
  configIssues: ValidationIssue[];
  configImportName?: string;
  configLegacy?: boolean;
  scriptOptions: { value: string; label: string }[];
  scriptSummary: string;
  scriptWarning?: string;
  scriptError?: string | null;
  localScript?: LocalScriptRecord | null;
}

const names = ['基础','配置文件','训练脚本','外观','背景与音乐','出靶与靶点','音效','数据与关于'];
const subtitles = [
  '常用训练设置；高级项收在下方「更多基础设置」。',
  'JSON 与基础表单共用同一草稿；导入预览不会自动应用。',
  '选择内置或本地出靶脚本；本地源码需你确认后才在本机运行。',
  '准星、背景与靶点外观，以及素材导入。',
  '本机音乐库、背景音乐音量与静音。',
  '无脚本时的生成模式、节拍、存活与区域。',
  '主音量、命中音包与试听。',
  '训练记录、行为日志与本地数据。',
];
const icons = [
  'M4 5H20V19H4Z M8 9H16 M8 13H13',
  'M6 3H16L20 7V21H4V3H6 M8 11H16 M8 15H13',
  'M8 4L4 8L8 12 M16 12L20 8L16 4 M13 5L11 19',
  'M12 2L3 7V17L12 22L21 17V7L12 2Z',
  'M9 18V5L21 3V16 M3 18H15V21H3Z',
  'M4 20L10 10L14 14L20 4 M20 4H15 M20 4V9',
  'M2 9H7L12 5V19L7 15H2Z M16 8Q20 12 16 16 M19 4Q26 12 19 20',
  'M3 6C3 1 21 1 21 6C21 11 3 11 3 6V18C3 23 21 23 21 18V6 M3 12C3 17 21 17 21 12',
];
const action = (label: string, id: string, disabled = false) => h('button', { type:'button', 'data-action':id, disabled }, label);
const row = (label:string, ...controls:VNode[]) => h('div',{class:'pref-row'},h('span',{},label),...controls);
// Set range bounds before value: otherwise the browser rounds decimals using step=1.
const input = (key:string, type:string, value:string|number, bounds = {}) => h('input',{ 'data-field':key, type, ...bounds, value });
const toggle = (label:string, key:string, checked:boolean, disabled=false) => row(label,h('input',{type:'checkbox','aria-label':label,'data-field':key,checked,disabled}));
const number = (label:string,key:string,value:number,min:number,max:number,required=false) => row(label,input(key,'number',value,{min,max,required,'aria-label':label}));
const color = (label:string,key:string,value:string) => row(label,h('label',{class:'pref-color'},h('output',{},value),input(key,'color',value,{'aria-label':label})));
const slider = (label:string,key:string,value:number,min:number,max:number,step:number,suffix='') => row(label,
  input(key,'range',value,{min,max,step,'aria-label':label,'data-unit':suffix}),h('output',{},suffix==='%'?`${Math.round(value*100)}%`:`${value}${suffix}`));
const select = (label:string,key:string,value:string,options:string[][]) => row(label,h('select',{'data-field':key,'aria-label':label},
  ...options.map(([id,name])=>h('option',{value:id,selected:id===value},name))));
const note = (title:string,...lines:(VNode|string)[]) => h('div',{class:'pref-note'},h('strong',{},title),...lines.map(l=>h('div',{},l)));
const preview = (title:string,...content:VNode[]) => h('div',{class:'pref-preview'},h('strong',{},title),...content);
const file = (label:string,hook:string,accept:string,text:string,removeAction?:string) => row(label,
  h('label',{class:'pref-file'},text,h('input',{type:'file','data-hook':hook,accept,hidden:true})),
  ...(removeAction ? [action('移除',removeAction)] : []));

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

function musicPanel(m:SettingsModel, state:MusicView): [VNode[],VNode?,VNode?] {
  const {library, currentId, currentName, ready, loading, error} = state;
  const {musicId:id, musicName:name} = m.preferences;
  const selected = library?.tracks.find(t => `library:${t.id}` === id);
  const changed = id !== currentId;
  // 本地导入在保存前只存在于草稿，列表里补一行待保存项，避免看起来像空库或导入丢失。
  const pending = !!(library && changed && ready && id.startsWith('library:') && name && !selected);
  const fields = [
    slider('音乐音量','musicVolume',m.preferences.musicVolume,0,1,0.01,'%'),
    toggle('静音背景音乐','musicMuted',m.settings.audio.musicMuted),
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

function configPanel(m: SettingsModel): [VNode[]] {
  const errors = m.configIssues.length
    ? [h('div',{class:'pref-note','data-hook':'config-errors',role:'alert'},
        h('strong',{},`校验问题（${m.configIssues.length}）`),
        ...m.configIssues.map(issue => h('div',{},`${issue.path}：${issue.message}`)))]
    : [h('div',{'data-hook':'config-errors'})];
  return [[
    h('div',{class:'pref-config'},
      h('label',{class:'pref-config__label',for:'config-json'},'配置文件 JSON (v2)'),
      h('textarea',{id:'config-json','data-hook':'config-json','aria-label':'配置文件 JSON','aria-describedby':'config-help',
        spellcheck:'false',wrap:'soft'},m.configText),
      h('div',{class:'pref-config__toolbar',role:'group','aria-label':'配置操作'},
        action('格式化','config-format',m.busy),
        action('恢复默认','config-restore-default',m.busy),
        action('导入文件预览','config-import-pick',m.busy),
        h('input',{hidden:true,type:'file',accept:'application/json,.json','data-hook':'config-import-file'}),
        action('导出配置','config-export-draft',m.busy)),
      ...(m.configImportName
        ? [h('div',{class:'pref-note'},
            h('strong',{},m.configLegacy ? '旧版配置预览（已迁移为 v2，尚未应用）' : '配置导入预览（尚未应用）'),
            h('div',{},m.configImportName),
            h('div',{},'点击「应用配置」后才会写入并生效；预览不会下载或执行外部引用。'))]
        : []),
      ...errors,
      h('details',{class:'pref-help',id:'config-help'},
        h('summary',{},'配置文件 v2'),
        h('ul',{},
          h('li',{},'与基础表单共用同一草稿，基础表单只编辑其中的高频字段；切换分区不丢失修改，点「应用配置」才写入并生效。'),
          h('li',{},'应用前校验版本、类型、范围、未知键、脚本参数与跨字段约束；失败不覆盖已保存设置。'),
          h('li',{},'导出不含本机路径、令牌、音乐二进制、历史或脚本源码；脚本参数放在 spawn.params 中。'),
          h('li',{},'旧版 settings/training 配置可导入预览并自动迁移为 v2；导入不会自动加载本地脚本或远程资源。'))),
    ),
  ]];
}

function scriptPanel(m: SettingsModel): [VNode[], VNode?, VNode?] {
  const local = m.localScript;
  return [[
    row('当前脚本', h('span',{}, m.scriptSummary)),
    row('切换脚本', h('span',{},'请在「基础」分区的出靶脚本选择内置脚本或已保存的本地脚本。')),
    row('本地 .lua 文件',
      action('选择本地脚本（需确认运行）','script-pick-local',m.busy),
      h('input',{hidden:true,type:'file',accept:'.lua,text/plain','data-hook':'local-script-file'})),
    ...(local
      ? [row('已保存本地脚本', h('span',{},`${local.name} · ${local.bytes} B`)),
         row('脚本签名与同意', h('span',{},`SHA-256 ${local.hash.slice(0, 16)}… · ${local.consentedAt}`)),
         row('本地脚本管理', action('移除本地脚本','script-remove-local',m.busy))]
      : [note('尚未保存本地脚本','选择文件并明确同意运行后，源码单独保存在本机，不写入导出配置或日志。')]),
    ...((m.scriptError || m.scriptWarning)
      ? [note('脚本状态', m.scriptError || m.scriptWarning || '')]
      : []),
    row('参数快照',
      h('pre',{'data-hook':'script-params',style:'width:60%;max-height:200px;overflow:auto;white-space:pre-wrap;margin:0'},
        JSON.stringify(m.preferences.spawnParams ?? {}, null, 2))),
  ],
  h('div',{class:'pref-note pref-note--dark'},h('strong',{},'训练脚本'),
    ...['内置默认（null）：无 Lua 运行时，沿用无脚本生成设置。',
      '内置脚本：uniform.lua / center.lua / circle.lua / x.lua / y.lua / distance.lua。',
      '本地脚本必须为不冲突的 .lua 文件名；不会从网络或配置路径加载源码。'].map(l=>h('div',{},l))),
  note('脚本边界',
    '每轮在专用 Worker 中运行，暂停冻结局内时间；离开或换局释放 Worker。',
    '脚本错误、超限或初始化失败会显示在训练 HUD 与本区，并回退内置生成，不中断训练。',
    '脚本参数在「配置文件」的 spawn.params 中编辑（大小/深度/节点有上限的 JSON）。',
    '导入配置不会自动执行或加载本地脚本；需手动选择并明确同意。')];
}

function panel(m:SettingsModel): [VNode[],VNode?,VNode?] {
  const {settings:s,preferences:p,training:t,crosshair:c}=m;
  const cal=s.calibration;
  switch(m.section) {
    case 0: return [[
      select('训练预设','trainPreset',t.preset,[['custom','自定义'],['casual','休闲'],['standard','标准'],['competitive','竞技']]),
      select('出靶脚本','spawnScript',p.spawnScript ?? '',m.scriptOptions.map(o=>[o.value,o.label])),
      ...(m.scriptWarning?[note('脚本提示',m.scriptWarning)]:[]),
      select('轮长','durationMode',p.durationMode,[['fixed','固定秒数'],['track','整曲时长（需音乐）']]),
      ...(p.durationMode==='fixed'
        ? [number('单局时长 (s)','durationSec',t.durationSec,10,300,true)]
        : []),
      slider('靶点半径','radiusPx',t.radiusPx,2,40,1,' px'),
      slider('灵敏度','sensitivity',s.sensitivity,0.05,5,0.01),
      select('准星预设','crosshairId',s.crosshairId,m.crosshairOptions.map(o=>[o.id,o.name])),
      row('背景音乐', h('span',{},p.musicName||'未选择音乐'), h('button',{type:'button','data-section':4},'选择音乐')),
      slider('命中反馈音量','hitVolume',s.audio.hitVolume,0,1,0.01,'%'),
      h('details',{class:'pref-advanced'},
        h('summary',{},'更多基础设置'),
        h('div',{class:'pref-advanced__body'},
          toggle('无限轮（手动退出）','roundsInfinite',p.rounds===null),
          ...(p.rounds!==null?[number('轮数','rounds',p.rounds ?? 1,1,999,true)]:[]),
          select('音乐循环','musicRepeat',p.musicRepeat,[['single','单曲循环（同曲）'],['list','列表循环（逐轮切换）']]),
          toggle('优先使用原始输入','rawInput',p.rawInput),
          row('鼠标校准',action(cal?'重新校准':'开始校准','calibrate')),
          ...(p.durationMode==='track'?[note('整曲时长','每轮时长取当前曲目完整时长；需要先选择背景音乐。')]:[]),
        )),
    ],
    preview('当前训练',
      h('div',{},`${p.durationMode==='track' ? '整曲时长' : `${t.durationSec} 秒`} × ${p.rounds===null?'无限轮':`${p.rounds} 轮`} · ${p.musicRepeat==='list'?'列表循环':'单曲循环'}`),
      h('div',{},p.musicName?`背景音乐：${p.musicName}`:'未选择背景音乐'),
      h('div',{},`脚本：${m.scriptSummary}`),
      h('div',{},`靶点 ${t.radiusPx} px · 灵敏度 ${s.sensitivity}`)),
    note('提示',
      '时长、轮数与音乐循环互不影响；高级项在「更多基础设置」里。',
      '旧版设置会自动迁移；外观、素材、校准与音频在左侧「更多设置」中。',
      '命中增强参数（feedback.boostDb / feedback.boostMs）可在「配置文件」中调整。')];
    case 1: return configPanel(m);
    case 2: return scriptPanel(m);
    case 3: return [[
      slider('准星大小','crosshairScale',s.crosshairScale??1,0.25,4,0.05,'×'),
      crosshairLines(c),
      slider('描边粗细','outline',c.outline.enabled?c.outline.thicknessPx:0,0,10,1,' px'),
      row('VALORANT 主准星代码',h('textarea',{'data-hook':'crosshair-code','aria-label':'VALORANT 主准星代码',placeholder:'粘贴代码，自动预览',maxlength:4096},m.crosshairCode)),
      color('背景色','background',p.background),
      file('背景图片','background-image','image/png,image/jpeg,image/webp',p.imageId?'更换图片':'选择图片',p.imageId?'remove-image':undefined),
      slider('背景亮度','brightness',p.brightness,0,1,0.01,'%'),
      color('靶点颜色','targetColor',p.targetColor),
      select('靶点外观','hollow',String(p.hollow),[['false','实心圆'],['true','空心圆']]),
      toggle('命中标记','marker',p.marker),
      toggle('显示移动轨迹','trail',p.trail),
      ...trailFields(p),
    ],
    preview('外观预览',h('canvas',{'data-hook':'crosshair-preview'}),h('label',{class:'pref-swatch'},'准星颜色',input('color','color',c.color,{'aria-label':'准星颜色'}))),
    note('训练对比度',h('span',{'data-hud':'crosshair-scale'}),'训练时添加反差边缘，预览倍率不影响训练。',h('span',{'data-hud':'crosshair'}),h('span',{'data-hud':'diameter'},`直径 ${t.radiusPx*2} px，圆内均可命中。`))];
    case 4:
      if (m.music) return musicPanel(m,m.music);
      return [[row('背景音乐',action('读取本机音乐库','music-open')),
        slider('音乐音量','musicVolume',p.musicVolume,0,1,0.01,'%'),
        toggle('静音背景音乐','musicMuted',s.audio.musicMuted)],
        preview('背景音乐',h('div',{},p.musicName||'未选择音乐')),
        note('本机音乐库','只保存在这台电脑；支持 MP3、WAV、OGG、M4A。')];
    case 5: {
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
      return [[...((p.spawnScript)?[note('脚本接管出靶',`当前已选择脚本 ${p.spawnScript}；生成模式、刷新延迟/间隔/节拍仍作为内置脚本的时序参数（delayMs / intervalMs / leadMs），其余字段用于无脚本回退。`)]:[]),
        select('生成模式','mode',p.mode,[['afterHit','命中后刷新'],['interval','固定间隔'],['music','跟随音乐鼓点']]),...timing,
        row('生成区域（宽 × 高）',...(['areaW','areaH'] as const).map(k=>input(k,'number',Math.round(t[k]*100),{min:20,max:100,'aria-label':k==='areaW'?'宽度 %':'高度 %'})),h('span',{},'%'))],
        music?preview('节奏预览',m.beats.length?h('div',{class:'pref-wave'},...m.peaks.map(v=>h('i',{style:`--peak:${v}`})),h('b',{},'出靶'),h('b',{},'鼓点')):h('span',{},'尚未检测到鼓点'),h('span',{},`提前 ${lead} ms`)):
        preview('生成区域',h('div',{class:'pref-region',style:`--area-w:${t.areaW};--area-h:${t.areaH};--target-color:${p.targetColor}`},h('i'))),
        music?note(`${p.leadMs?'手动':'自动'}提前量 · ${lead} ms`,p.musicName?`${p.musicName} · ${m.beats.length} 个鼓点`:'请先在背景中保存音乐。',action('选择音乐 →','music-open'),'自动模式根据个人平均命中耗时调整。'):note('出靶规则',
          p.mode==='interval'?'下一靶出现时，未命中的旧靶计为漏球。':'命中后按设定延迟刷新，空枪不刷新。',
          '位置策略已迁移为内置 Lua 脚本（基础分区选择）；传统生成模式与延迟/间隔仍传给内置脚本作为时序参数，并与之前的 JS 生成器保持同一约束。',
          '在「背景与音乐」中添加音乐即可设置节奏训练。')];
    }
    case 6: return [[slider('主音量','volume',s.audio.masterVolume,0,1,0.01,'%'),
      select('命中音','hitSoundPackId',s.hitSoundPackId,m.hitSoundOptions.map(o=>[o.id,o.name])),
      row('自定义单段命中音',action('选择文件','import-hit-sound'),h('input',{hidden:true,type:'file',accept:'audio/*','data-hook':'hit-sound-file'})),
      row('自定义五段命中音',action('选择五段','import-kill-sequence'),h('input',{hidden:true,type:'file',multiple:true,accept:'audio/*','data-hook':'kill-sequence-files'})),
      toggle('静音命中音','hitMuted',s.audio.hitMuted),toggle('全部静音','muted',s.audio.muted)],
      preview('命中音试听',h('canvas',{'data-hook':'sample-wave','aria-label':'命中音波形'}),
        h('div',{class:'pref-sounds'},...[0,1,2,3,4].map(i=>h('button',{'data-action':'preview-sound','data-index':i},`▶ 0${i+1}`))),
        h('span',{'data-hud':'audio'},m.audioNotice)),
      note('命中音试听','试听只播放所选音效。五段音效按命中顺序循环，空枪不推进。',
        '文件名需含 Kill 1 至 Kill 5，单文件 ≤ 3 MB。',
        '命中音量在「基础」；短时增强参数 feedback.boostDb / feedback.boostMs 可在「配置文件」中调整。有音乐时放大原声，无音乐时播放所选命中音，静音优先。')];
    default:return [[toggle('保存训练历史','saveHistory',p.saveHistory),toggle('录制训练','recordTraining',p.recordTraining),
      row('记录鼠标轨迹',h('select',{'data-field':'logSampleHz','aria-label':'记录鼠标轨迹'},
        ...[['0','关闭'],['60','60 Hz'],['120','120 Hz（默认）']].map(([id,name])=>
          h('option',{value:id,selected:id===String(s.logSampleHz)},name)))),
      row('导出行为日志（.aimlog ZIP）',action('导出日志','export-logs')),
      row('清空全部数据',action('清空数据','clear'))],
      preview('本地存储',h('em',{},`${m.storedRounds} 局`),h('div',{},`历史记录占用 ${m.historyKb} KB`),
        h('div',{},`行为日志最多保留最近 ${m.logRetention ?? 50} 局；缺失或损坏的日志不会导出。`),
        ...(m.logExportInfo ? [h('div',{},m.logExportInfo)] : []),
        h('span',{},'清空浏览器数据不会删除本机音乐库。')),note('关于 Aim Demo',`版本 ${__APP_VERSION__} · 浏览器本地训练`,'按 Esc 暂停，窗口失焦时自动暂停。',
        '录制训练：录制画面与声音，不包含页面顶部计数 HUD；每次训练最长 5 分钟，仅保存在本机。',
        '录像仅保留在当前结算页，刷新、开始下一局或退出后不保留；需在结算页手动点击「下载录像」保存。',
        '行为日志按实际渲染帧采样（默认目标 120 Hz，可关/60/120）；掉帧错过的采样槽计入 droppedSamples，不生成重复补点。',
        `导出行为日志会打包 manifest.json 与每局有效 .aimlog（旧 V1 保持原格式）；未记录、超过 ${m.logRetention ?? 50} 局留存上限或校验失败的文件会跳过并在结果中计数。`)];
  }
}

export function settingsScreen(m: SettingsModel): VNode {
  const [fields,visual,detail]=panel(m);
  const config = m.section === 1;
  const state=m.music;
  const removing=state?.currentId && !m.preferences.musicId;
  const actions = m.conflict ? [action('重新加载','music-reload'),action('保留编辑','music-keep')] :
    m.section === 1 ? [action('恢复当前已保存','config-revert',m.busy),action('应用配置','config-apply',m.busy)] :
    state ? [action('取消','music-cancel',m.busy),action(removing?'保存并移除':'保存设置','save-section',
      m.busy || state.loading || (!!m.preferences.musicId && !state.ready))] :
    [action('恢复默认','restore-section',m.busy),action('保存设置','save-section',m.busy)];
  const confirm=!!state?.confirming;
  return h('section',{'data-screen':'settings',class:'prefs'},
    h('header',{inert:confirm},h('h1',{},'设置'),h('a',{href:'#/home'},'←　返回首页')),
    h('div',{class:'pref-layout',inert:confirm},
      h('nav',{'aria-label':'设置分区'},
        ...[0,1,2].map(i=>h('button',{'data-section':i,'aria-current':m.section===i?'page':'false',disabled:m.busy},
          h('svg',{viewBox:'0 0 24 24','aria-hidden':'true'},h('path',{d:icons[i]})),names[i])),
        h('details',{class:'pref-nav-more',open:m.section>=3},
          h('summary',{},m.section>=3?`更多设置 · ${names[m.section]}`:'更多设置'),
          ...[3,4,5,6,7].map(i=>h('button',{'data-section':i,'aria-current':m.section===i?'page':'false',disabled:m.busy},
            h('svg',{viewBox:'0 0 24 24','aria-hidden':'true'},h('path',{d:icons[i]})),names[i])))),
      h('main',{},h('h2',{},state?'背景与音乐  /  本机音乐库':names[m.section]),h('p',{},state?'只保存在这台电脑。保存选曲不会自动开启跟拍。':subtitles[m.section]),
        h('div',{class:config?'pref-content pref-content--config':'pref-content'},
          h('fieldset',{disabled:m.busy,class:m.section===0?'pref-basic':''},...fields),
          ...(visual&&detail?[h('aside',{},visual,detail)]:[])))),
    h('footer',{inert:confirm},h('span',{role:'status','data-hud':'settings'},m.conflict?'其他标签页已更改背景设置，请选择如何处理。':m.message||'草稿跨分区共享，保存或应用后立即生效。'),...actions),
    ...(confirm?[h('div',{class:'library-overlay'},h('div',{role:'dialog','aria-modal':'true','aria-labelledby':'delete-question'},
      h('h2',{id:'delete-question'},`永久删除「${m.preferences.musicName}」？`),
      h('p',{},'将删除本机库中的音频和拍谱，其他浏览器也将无法读取。不会删除原文件或训练成绩。此操作无法撤销。'),
      h('div',{class:'library-controls'},action('取消','music-dismiss',m.busy),action('永久删除','music-confirm',m.busy))))]:[]));
}
