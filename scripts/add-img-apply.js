#!/usr/bin/env node
/**
 * #30 图片/应用题幂等追加器（电工 / 计网）
 *
 * 用法：
 *   node scripts/add-img-apply.js --subject=ee            # dry-run，只预览
 *   node scripts/add-img-apply.js --subject=ee --write     # 落盘（写前备份 /tmp，写后 node --check）
 *   node scripts/add-img-apply.js --subject=net --write
 *
 * 规则（与用户红线一致）：
 *  - 只在 *-bank.js 末尾 IIFE `})();` 之前插入新的单行 push(...)，不改加载链/渲染/判分。
 *  - 按 `"id":"<id>"` 去重，重复运行幂等（已存在的 id 自动跳过）。
 *  - 新题字段对齐 img-ee-01 模板：id/module/subject/chapter/knowledgePoint/type/typeLabel/
 *    difficulty/difficultyLabel/stem(含内联 SVG)/options/answer/analysis/tags/source/score/steps/pitfalls。
 *  - SVG 属性统一用单引号，stem 用反引号包裹，最终 JSON.stringify 落盘为双引号合法 JS。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const subjectArg = (args.find((a) => a.startsWith('--subject=')) || '').split('=')[1] || 'ee';
const BANK_FILE = { ee: 'ee-bank.js', net: 'net-bank.js' };
const SUBJECT_NAME = { ee: '电工电子技术基础', net: '计算机网络基础' };
const FILE = path.join(ROOT, BANK_FILE[subjectArg] || BANK_FILE.ee);

/* ============================ 电工电子技术基础 ============================ */
const EE_QUESTIONS = [
  {
    id: 'img-ee-06',
    module: 'major',
    subject: '电工电子技术基础',
    chapter: 'ch-ee-2',
    knowledgePoint: '运算放大器',
    type: 'single',
    typeLabel: '单选',
    difficulty: 2,
    difficultyLabel: '中等',
    stem: `如下图，理想运放构成反相比例放大器：输入 Ui=+2V 经 R1=10kΩ 接反相输入端，Rf=30kΩ 跨接在输出端与反相输入端之间，同相输入端接地。求输出电压 Uo。<br><svg width='280' height='160' xmlns='http://www.w3.org/2000/svg'><rect width='280' height='160' fill='#fafafa'/><polygon points='150,45 150,115 215,80' fill='none' stroke='#333' stroke-width='2'/><text x='158' y='66' font-size='13'>-</text><text x='158' y='100' font-size='13'>+</text><text x='172' y='84' font-size='11'>A</text><line x1='18' y1='64' x2='52' y2='64' stroke='#333' stroke-width='2'/><rect x='52' y='54' width='38' height='20' fill='none' stroke='#333' stroke-width='2'/><text x='60' y='69' font-size='11'>R1</text><line x1='90' y1='64' x2='150' y2='64' stroke='#333' stroke-width='2'/><text x='8' y='60' font-size='12'>Ui</text><line x1='150' y1='96' x2='128' y2='96' stroke='#333' stroke-width='2'/><line x1='128' y1='96' x2='128' y2='128' stroke='#333' stroke-width='2'/><line x1='118' y1='128' x2='138' y2='128' stroke='#333' stroke-width='2'/><line x1='122' y1='134' x2='134' y2='134' stroke='#333' stroke-width='2'/><line x1='126' y1='140' x2='130' y2='140' stroke='#333' stroke-width='2'/><line x1='215' y1='80' x2='258' y2='80' stroke='#333' stroke-width='2'/><text x='240' y='74' font-size='12'>Uo</text><path d='M232,80 L232,22 L150,22 L150,64' fill='none' stroke='#333' stroke-width='2'/><rect x='176' y='12' width='40' height='20' fill='#fafafa' stroke='#333' stroke-width='2'/><text x='184' y='27' font-size='11'>Rf</text><circle cx='150' cy='64' r='3' fill='#333'/></svg>`,
    options: ['-6V', '+6V', '-2V', '+2V'],
    answer: '-6V',
    analysis: '【审题】图为理想运放反相比例放大器，Ui=+2V 经 R1=10kΩ 接反相端，Rf=30kΩ 跨接输出与反相端，同相端接地，求 Uo。【公式】反相比例增益 Au=Uo/Ui=-Rf/R1；由虚短 U+=U-=0（反相端虚地）、虚断输入电流为零，流过 R1 与 Rf 的电流相等。【分步推导】① Au=-30/10=-3。② Uo=Au·Ui=-3×2=-6V。③ 负号表示输出与输入反相。④ 验算：I=(Ui-0)/R1=2/10k=0.2mA，Uo=0-I·Rf=-0.2mA×30k=-6V，一致。【答案】-6V（选项 A）。【易错】漏负号选 +6V；把 R1/Rf 比反得 -2V；只算增益忘记乘 Ui。',
    tags: ['带图', '运算放大器', '反相比例'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】反相比例 Uo=-(Rf/R1)·Ui=-3×2=-6V，负号表示反相',
      '【第一步：认电路】输入经 R1 接反相端、Rf 反馈到反相端、同相端接地，是反相比例放大器',
      '【第二步：求增益】Au=-Rf/R1=-30k/10k=-3',
      '【第三步：代入】Uo=-3×(+2V)=-6V，输出与输入极性相反',
      '【第四步：虚短虚断验算】反相端虚地 0V，I=2V/10kΩ=0.2mA，Uo=-I·Rf=-0.2mA×30kΩ=-6V',
      '【答案】-6V（A）'
    ],
    pitfalls: [
      '漏负号选 +6V：反相放大器输出与输入反相',
      '把 Rf/R1 比反成 R1/Rf，误得 -2V',
      '只算出增益 -3，忘记再乘 Ui=2V',
      '误以为同相端接地则输出为 0：实际反相端虚地，输出并不为零'
    ]
  },
  {
    id: 'img-ee-07',
    module: 'major',
    subject: '电工电子技术基础',
    chapter: 'ch-ee-2',
    knowledgePoint: '逻辑门',
    type: 'single',
    typeLabel: '单选',
    difficulty: 1,
    difficultyLabel: '基础',
    stem: `如下图所示二输入与门（AND），当 A=1、B=1 时，输出 Y 为（ ）。<br><svg width='240' height='130' xmlns='http://www.w3.org/2000/svg'><rect width='240' height='130' fill='#fafafa'/><path d='M50,35 L95,35 A32,32 0 0 1 95,99 L50,99 Z' fill='none' stroke='#333' stroke-width='2'/><text x='60' y='72' font-size='11' font-weight='bold'>AND</text><line x1='14' y1='55' x2='50' y2='55' stroke='#333' stroke-width='2'/><line x1='14' y1='79' x2='50' y2='79' stroke='#333' stroke-width='2'/><text x='4' y='59' font-size='12'>A</text><text x='4' y='83' font-size='12'>B</text><line x1='127' y1='67' x2='176' y2='67' stroke='#333' stroke-width='2'/><text x='182' y='71' font-size='12'>Y</text></svg>`,
    options: ['0', '1', '不确定', '2'],
    answer: '1',
    analysis: '【审题】图示为二输入与门（AND），A=1、B=1，求输出 Y。【公式】与逻辑 Y=A·B（全 1 出 1，有 0 出 0）。【分步推导】① A·B=1·1=1。② 与门仅当所有输入均为高电平时输出高电平。③ 若任一输入为 0，则 Y=0。【答案】1（选项 B）。【易错】把与门当成或门（1+1=1 本题碰巧相同，但 1、0 组合结果不同）；把输出写成 2（逻辑量只有 0/1）。',
    tags: ['带图', '逻辑门', '与门'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】与门 Y=A·B，全 1 出 1、有 0 出 0；1·1=1',
      '【第一步：认符号】直边加半圆的 D 形符号、内标 AND，为与门',
      '【第二步：代真值】A=1、B=1，Y=1·1=1',
      '【第三步：规则复核】与门要求所有输入为 1 才输出 1，本题满足',
      '【答案】1（B）'
    ],
    pitfalls: [
      '误按或门计算：或门 1+1=1 本题碰巧相同，但 1、0 组合会出错',
      '把逻辑输出写成数值 2：布尔量只有 0 和 1',
      '混淆与门、或门符号：与门为半圆输出，或门为凹弧输出'
    ]
  },
  {
    id: 'img-ee-08',
    module: 'major',
    subject: '电工电子技术基础',
    chapter: 'ch-ee-2',
    knowledgePoint: '二极管',
    type: 'single',
    typeLabel: '单选',
    difficulty: 2,
    difficultyLabel: '中等',
    stem: `如下图，硅二极管 D 与电阻 R=1kΩ 串联后接 U=6V 直流电源，二极管正向导通，硅管正向压降 Ud=0.7V。求回路电流 I。<br><svg width='260' height='150' xmlns='http://www.w3.org/2000/svg'><rect width='260' height='150' fill='#fafafa'/><line x1='40' y1='35' x2='95' y2='35' stroke='#333' stroke-width='2'/><rect x='95' y='25' width='44' height='20' fill='none' stroke='#333' stroke-width='2'/><text x='108' y='40' font-size='11'>R</text><line x1='139' y1='35' x2='200' y2='35' stroke='#333' stroke-width='2'/><line x1='200' y1='35' x2='200' y2='58' stroke='#333' stroke-width='2'/><polygon points='188,58 212,58 200,82' fill='none' stroke='#333' stroke-width='2'/><line x1='186' y1='86' x2='214' y2='86' stroke='#333' stroke-width='2'/><line x1='200' y1='86' x2='200' y2='115' stroke='#333' stroke-width='2'/><text x='216' y='74' font-size='11'>D</text><line x1='200' y1='115' x2='40' y2='115' stroke='#333' stroke-width='2'/><line x1='40' y1='35' x2='40' y2='62' stroke='#333' stroke-width='2'/><line x1='28' y1='62' x2='52' y2='62' stroke='#333' stroke-width='2.5'/><line x1='33' y1='78' x2='47' y2='78' stroke='#333' stroke-width='2.5'/><line x1='40' y1='78' x2='40' y2='115' stroke='#333' stroke-width='2'/><text x='14' y='74' font-size='12'>U</text><polygon points='160,30 170,35 160,40' fill='#333'/><text x='166' y='24' font-size='11'>I</text></svg>`,
    options: ['5.3mA', '6.0mA', '6.7mA', '0.7mA'],
    answer: '5.3mA',
    analysis: '【审题】硅二极管 D 与 R=1kΩ 串联接 U=6V，二极管正向导通，硅管正向压降 Ud=0.7V，求回路电流 I。【公式】KVL：U=IR+Ud，故 I=(U-Ud)/R；硅管正向压降约 0.6~0.7V，锗管约 0.2~0.3V。【分步推导】① 导通后管压降 0.7V。② 电阻两端电压 UR=6-0.7=5.3V。③ I=5.3V/1000Ω=5.3mA。④ 验算 UR=I·R=5.3mA×1kΩ=5.3V，加 Ud 0.7V 等于 6V。【答案】5.3mA（选项 A）。【易错】忽略管压降直接 6/1k=6mA；把压降加反成 (6+0.7)/1k=6.7mA；单位未换算（1kΩ=1000Ω）。',
    tags: ['带图', '二极管', '正向导通'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】I=(U-Ud)/R=(6-0.7)/1000=5.3mA，硅管导通压降取 0.7V',
      '【第一步：判状态】阳极电位高于阴极，二极管正向导通，压降取 0.7V',
      '【第二步：列 KVL】U=IR+Ud，故 IR=U-Ud=5.3V',
      '【第三步：求电流】I=5.3V/1000Ω=0.0053A=5.3mA',
      '【第四步：验算】I·R=5.3V，5.3+0.7=6V，与电源电压一致',
      '【答案】5.3mA（A）'
    ],
    pitfalls: [
      '忽略 0.7V 管压降，误得 6mA',
      '把压降方向加反，误得 6.7mA',
      '单位换算错：1kΩ=1000Ω，结果换算成 mA 要乘 1000',
      '把硅管 0.7V 与锗管 0.3V 混用'
    ]
  },
  {
    id: 'img-ee-09',
    module: 'major',
    subject: '电工电子技术基础',
    chapter: 'ch-ee-2',
    knowledgePoint: '三极管',
    type: 'single',
    typeLabel: '单选',
    difficulty: 2,
    difficultyLabel: '中等',
    stem: `如下图所示 NPN 三极管（B 基极、C 集电极、E 发射极），测得 Vb=0.7V、Ve=0V、Vc=5V。该管工作在（ ）。<br><svg width='200' height='150' xmlns='http://www.w3.org/2000/svg'><rect width='200' height='150' fill='#fafafa'/><line x1='20' y1='75' x2='80' y2='75' stroke='#333' stroke-width='2'/><line x1='80' y1='58' x2='80' y2='92' stroke='#333' stroke-width='2.5'/><line x1='80' y1='62' x2='132' y2='36' stroke='#333' stroke-width='2'/><line x1='132' y1='36' x2='168' y2='36' stroke='#333' stroke-width='2'/><line x1='80' y1='88' x2='132' y2='114' stroke='#333' stroke-width='2'/><line x1='132' y1='114' x2='168' y2='114' stroke='#333' stroke-width='2'/><polygon points='112,104 124,110 114,116' fill='#333'/><text x='8' y='71' font-size='12'>B</text><text x='172' y='40' font-size='12'>C</text><text x='172' y='118' font-size='12'>E</text><text x='96' y='30' font-size='11'>Vb=0.7V</text><text x='96' y='138' font-size='11'>Ve=0V</text><text x='120' y='24' font-size='11'>Vc=5V</text></svg>`,
    options: ['放大状态', '饱和状态', '截止状态', '击穿状态'],
    answer: '放大状态',
    analysis: '【审题】NPN 三极管，Vb=0.7V、Ve=0V、Vc=5V，判断工作区。【判据】放大区：发射结正偏（Vbe≈0.7V）且集电结反偏（Vc>Vb，即 Vcb>0）；饱和区：发射结、集电结均正偏（Vce≈0.2~0.3V）；截止区：发射结零偏或反偏（Vbe≤0）。【分步推导】① Vbe=Vb-Ve=0.7V，发射结正偏（硅管导通）。② Vcb=Vc-Vb=5-0.7=4.3V>0，集电结反偏。③ 两结一正一反，满足放大条件，且 Vce=Vc-Ve=5V 远大于饱和压降。【答案】放大状态（选项 A）。【易错】只看 Vbe=0.7 就判饱和（饱和还需集电结正偏、Vce 很小）；把 Vc=5V 误当饱和；忽略 NPN 与 PNP 偏置极性相反。',
    tags: ['带图', '三极管', '工作状态'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】NPN 放大：发射结正偏 Vbe≈0.7V、集电结反偏 Vc>Vb；本题 Vbe=0.7、Vcb=4.3>0',
      '【第一步：算发射结电压】Vbe=Vb-Ve=0.7-0=0.7V，发射结正偏',
      '【第二步：算集电结电压】Vcb=Vc-Vb=5-0.7=4.3V>0，集电结反偏',
      '【第三步：对照工作区】一正偏一反偏=放大；饱和需两结都正偏且 Vce≈0.2V，截止需 Vbe≤0',
      '【答案】放大状态（A）'
    ],
    pitfalls: [
      '只凭 Vbe=0.7V 判饱和：饱和还要求集电结正偏、Vce 接近饱和压降',
      '把 Vc=5V 高电位误判为饱和：放大区集电极电位通常最高',
      '混淆 NPN 与 PNP 偏置方向：PNP 为 Veb 正偏、Vc<Vb',
      '把击穿（反向电压超限）与正常放大混淆：本题电压均在正常范围'
    ]
  },
  {
    id: 'img-ee-10',
    module: 'major',
    subject: '电工电子技术基础',
    chapter: 'ch-ee-2',
    knowledgePoint: '串联分压',
    type: 'single',
    typeLabel: '单选',
    difficulty: 1,
    difficultyLabel: '基础',
    stem: `如下图，R1=2kΩ 与 R2=3kΩ 串联后接在 U=10V 电源上，求 R2 两端电压 U2。<br><svg width='250' height='140' xmlns='http://www.w3.org/2000/svg'><rect width='250' height='140' fill='#fafafa'/><line x1='38' y1='32' x2='72' y2='32' stroke='#333' stroke-width='2'/><rect x='72' y='22' width='42' height='20' fill='none' stroke='#333' stroke-width='2'/><text x='82' y='37' font-size='11'>R1</text><line x1='114' y1='32' x2='170' y2='32' stroke='#333' stroke-width='2'/><line x1='170' y1='32' x2='170' y2='48' stroke='#333' stroke-width='2'/><rect x='158' y='48' width='24' height='42' fill='none' stroke='#333' stroke-width='2'/><text x='163' y='73' font-size='11'>R2</text><line x1='170' y1='90' x2='170' y2='112' stroke='#333' stroke-width='2'/><line x1='170' y1='112' x2='38' y2='112' stroke='#333' stroke-width='2'/><line x1='38' y1='32' x2='38' y2='60' stroke='#333' stroke-width='2'/><line x1='26' y1='60' x2='50' y2='60' stroke='#333' stroke-width='2.5'/><line x1='31' y1='78' x2='45' y2='78' stroke='#333' stroke-width='2.5'/><line x1='38' y1='78' x2='38' y2='112' stroke='#333' stroke-width='2'/><text x='12' y='74' font-size='12'>U</text><text x='188' y='72' font-size='12'>U2</text><polygon points='132,27 142,32 132,37' fill='#333'/></svg>`,
    options: ['6V', '4V', '5V', '10V'],
    answer: '6V',
    analysis: '【审题】R1=2kΩ、R2=3kΩ 串联接 U=10V，求 R2 分压 U2。【公式】串联电流相同，总电阻 R=R1+R2，分压公式 U2=U·R2/(R1+R2)。【分步推导】① R=2+3=5kΩ。② I=U/R=10V/5kΩ=2mA。③ U2=I·R2=2mA×3kΩ=6V（或直接 10×3/5=6V）。④ 校验 U1=10×2/5=4V，U1+U2=10V。【答案】6V（选项 A）。【易错】把 R2 与 R1 比反得 4V；误用 U·R1/R2；忘记串联电阻相加。',
    tags: ['带图', '串联分压', '电阻串联'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】串联分压 U2=U·R2/(R1+R2)=10×3/(2+3)=6V',
      '【第一步：求总电阻】R=R1+R2=2+3=5kΩ',
      '【第二步：求电流】I=U/R=10/5k=2mA，串联各处电流相同',
      '【第三步：求 R2 电压】U2=I·R2=2mA×3kΩ=6V',
      '【第四步：校验】U1=4V，4+6=10V 等于电源电压',
      '【答案】6V（A）'
    ],
    pitfalls: [
      '把分压比写反，误得 U2=10×2/5=4V（那是 R1 的电压）',
      '误用 U·R1/R2 等错误比例',
      '忘记串联总电阻为各电阻之和',
      '单位不统一：kΩ 与 V 配合时电流为 mA，注意量纲'
    ]
  },
  {
    id: 'img-ee-11',
    module: 'major',
    subject: '电工电子技术基础',
    chapter: 'ch-ee-2',
    knowledgePoint: '基尔霍夫电流定律',
    type: 'single',
    typeLabel: '单选',
    difficulty: 2,
    difficultyLabel: '中等',
    stem: `如下图节点，已知支路电流 I1=3A、I2=2A 均流入节点，求流出节点的 I3。<br><svg width='220' height='140' xmlns='http://www.w3.org/2000/svg'><rect width='220' height='140' fill='#fafafa'/><circle cx='110' cy='70' r='5' fill='#333'/><line x1='24' y1='38' x2='104' y2='66' stroke='#333' stroke-width='2'/><polygon points='96,60 106,67 94,71' fill='#333'/><text x='14' y='34' font-size='12'>I1=3A</text><line x1='110' y1='16' x2='110' y2='64' stroke='#333' stroke-width='2'/><polygon points='105,56 110,66 115,56' fill='#333'/><text x='118' y='26' font-size='12'>I2=2A</text><line x1='116' y1='74' x2='196' y2='102' stroke='#333' stroke-width='2'/><polygon points='184,94 196,102 183,105' fill='#333'/><text x='160' y='122' font-size='12'>I3=?</text></svg>`,
    options: ['5A', '1A', '6A', '0A'],
    answer: '5A',
    analysis: '【审题】节点三条支路，I1=3A、I2=2A 流入，I3 流出，求 I3。【定律】基尔霍夫电流定律 KCL：任一节点，流入电流之和等于流出电流之和（ΣI入=ΣI出），本质是电荷守恒。【分步推导】① I1+I2=3+2=5A 流入。② 由 KCL，I3=I1+I2=5A 流出。③ 若规定流入为正、流出为负，则 I1+I2-I3=0。【答案】5A（选项 A）。【易错】把流出当流入相减得 1A；忽略电流方向；KCL 对广义节点（闭合面）同样成立。',
    tags: ['带图', '基尔霍夫电流定律', 'KCL'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】KCL：流入之和=流出之和，I3=I1+I2=3+2=5A',
      '【第一步：定方向】I1、I2 箭头指向节点（流入），I3 离开节点（流出）',
      '【第二步：列方程】ΣI入=ΣI出：3+2=I3',
      '【第三步：求解】I3=5A，方向为流出节点',
      '【答案】5A（A）'
    ],
    pitfalls: [
      '把流出电流也相加或相减，误得 1A（3-2）',
      '忽略箭头方向，未区分流入与流出',
      '误以为 KCL 只适用于单个节点：对任意闭合面（广义节点）同样成立',
      '单位混淆：电流均为 A，直接代数相加'
    ]
  },
  {
    id: 'img-ee-12',
    module: 'major',
    subject: '电工电子技术基础',
    chapter: 'ch-ee-2',
    knowledgePoint: '戴维南定理',
    type: 'single',
    typeLabel: '单选',
    difficulty: 3,
    difficultyLabel: '较难',
    stem: `如下图，某有源二端网络的戴维南等效电路为开路电压 Uoc=12V 串联等效内阻 Req=4Ω，外接负载 RL=2Ω。求负载电流 I。<br><svg width='250' height='140' xmlns='http://www.w3.org/2000/svg'><rect width='250' height='140' fill='#fafafa'/><line x1='38' y1='32' x2='70' y2='32' stroke='#333' stroke-width='2'/><rect x='70' y='22' width='44' height='20' fill='none' stroke='#333' stroke-width='2'/><text x='78' y='37' font-size='11'>Req</text><line x1='114' y1='32' x2='170' y2='32' stroke='#333' stroke-width='2'/><line x1='170' y1='32' x2='170' y2='48' stroke='#333' stroke-width='2'/><rect x='158' y='48' width='24' height='42' fill='none' stroke='#333' stroke-width='2'/><text x='163' y='73' font-size='11'>RL</text><line x1='170' y1='90' x2='170' y2='112' stroke='#333' stroke-width='2'/><line x1='170' y1='112' x2='38' y2='112' stroke='#333' stroke-width='2'/><line x1='38' y1='32' x2='38' y2='60' stroke='#333' stroke-width='2'/><line x1='26' y1='60' x2='50' y2='60' stroke='#333' stroke-width='2.5'/><line x1='31' y1='78' x2='45' y2='78' stroke='#333' stroke-width='2.5'/><line x1='38' y1='78' x2='38' y2='112' stroke='#333' stroke-width='2'/><text x='8' y='74' font-size='11'>Uoc</text><text x='188' y='72' font-size='11'>I</text><polygon points='132,27 142,32 132,37' fill='#333'/></svg>`,
    options: ['2A', '3A', '1.5A', '6A'],
    answer: '2A',
    analysis: '【审题】戴维南等效电路 Uoc=12V 串联 Req=4Ω，外接 RL=2Ω，求负载电流 I。【公式】戴维南等效后为单回路串联，I=Uoc/(Req+RL)；负载电压 UL=I·RL。【分步推导】① 总电阻 R=Req+RL=4+2=6Ω。② I=12V/6Ω=2A。③ 负载电压 UL=2A×2Ω=4V，内阻压降 I·Req=8V，8+4=12V 校验。④ 注意不能只用 Uoc/Req 或 Uoc/RL。【答案】2A（选项 A）。【易错】漏掉 Req 直接 12/2=6A；漏掉 RL 得 3A；把内阻与负载并联处理。',
    tags: ['带图', '戴维南定理', '等效电路'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】戴维南等效后串联回路 I=Uoc/(Req+RL)=12/(4+2)=2A',
      '【第一步：画等效电路】Uoc 与 Req 串联，再接 RL，构成单回路',
      '【第二步：求总电阻】R=Req+RL=4+2=6Ω',
      '【第三步：求电流】I=Uoc/R=12/6=2A',
      '【第四步：校验】内阻压降 2×4=8V，负载电压 2×2=4V，合计 12V',
      '【答案】2A（A）'
    ],
    pitfalls: [
      '漏掉等效内阻 Req，误得 12/2=6A',
      '漏掉负载 RL，误得 12/4=3A',
      '把 Req 与 RL 误当并联',
      '戴维南等效只对外电路成立，求 Req 时独立源要置零（电压源短路、电流源开路）'
    ]
  }
];

/* ============================ 计算机网络基础（后续批次补充） ============================ */
const NET_QUESTIONS = [
  {
    id: 'img-net-06',
    module: 'major',
    subject: '计算机网络基础',
    chapter: 'ch-net-1',
    knowledgePoint: '封装',
    type: 'single',
    typeLabel: '单选',
    difficulty: 2,
    difficultyLabel: '中等',
    stem: `如下图，发送方数据自上而下经过 OSI 各层时逐层加首部（封装）。传输层封装后的数据单元（PDU）称为（ ）。<br><svg width='270' height='172' xmlns='http://www.w3.org/2000/svg'><rect width='270' height='172' fill='#fafafa'/><rect x='18' y='12' width='120' height='22' fill='#e3f2fd' stroke='#333'/><text x='30' y='27' font-size='11'>应用层</text><rect x='18' y='42' width='120' height='22' fill='#e3f2fd' stroke='#333'/><text x='30' y='57' font-size='11'>传输层</text><rect x='18' y='72' width='120' height='22' fill='#fff3e0' stroke='#333'/><text x='30' y='87' font-size='11'>网络层</text><rect x='18' y='102' width='120' height='22' fill='#fff3e0' stroke='#333'/><text x='30' y='117' font-size='11'>数据链路层</text><rect x='18' y='132' width='120' height='22' fill='#f3e5f5' stroke='#333'/><text x='30' y='147' font-size='11'>物理层</text><line x1='142' y1='23' x2='162' y2='23' stroke='#333' stroke-width='1.5'/><polygon points='158,19 164,23 158,27' fill='#333'/><text x='168' y='27' font-size='11'>数据 Data</text><line x1='142' y1='53' x2='162' y2='53' stroke='#333' stroke-width='1.5'/><polygon points='158,49 164,53 158,57' fill='#333'/><text x='168' y='57' font-size='11'>报文段 Segment</text><line x1='142' y1='83' x2='162' y2='83' stroke='#333' stroke-width='1.5'/><polygon points='158,79 164,83 158,87' fill='#333'/><text x='168' y='87' font-size='11'>分组 Packet</text><line x1='142' y1='113' x2='162' y2='113' stroke='#333' stroke-width='1.5'/><polygon points='158,109 164,113 158,117' fill='#333'/><text x='168' y='117' font-size='11'>帧 Frame</text><line x1='142' y1='143' x2='162' y2='143' stroke='#333' stroke-width='1.5'/><polygon points='158,139 164,143 158,147' fill='#333'/><text x='168' y='147' font-size='11'>比特 Bit</text></svg>`,
    options: ['报文段（Segment）', '分组（Packet）', '帧（Frame）', '比特（Bit）'],
    answer: '报文段（Segment）',
    analysis: '【审题】OSI 发送方自上而下封装，问传输层 PDU 名称。【知识点】各层 PDU：应用层数据（Data）、传输层报文段 Segment（TCP）/数据报 Datagram（UDP）、网络层分组/包 Packet、数据链路层帧 Frame、物理层比特 Bit。【分步推导】① 数据在应用层为 Data。② 到传输层加 TCP/UDP 首部，成为报文段 Segment。③ 网络层加 IP 首部成 Packet，数据链路层加帧头帧尾成 Frame，物理层转成比特流。【答案】报文段（Segment，选项 A）。【易错】把网络层 Packet 与传输层 Segment 混淆；把数据链路层 Frame 当成传输层；忽略 UDP 称数据报。',
    tags: ['带图', 'OSI', '封装'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】传输层 PDU=报文段 Segment；网络层=分组 Packet；数据链路层=帧 Frame；物理层=比特',
      '【第一步：定层次】题目问传输层，对应 TCP/UDP 首部封装',
      '【第二步：对 PDU】传输层加端口/序号等首部后称 Segment（UDP 可称 Datagram）',
      '【第三步：排除干扰】Packet 是网络层、Frame 是数据链路层、Bit 是物理层',
      '【答案】报文段（Segment）（A）'
    ],
    pitfalls: [
      '把传输层 Segment 与网络层 Packet 混淆',
      '把数据链路层 Frame 误当传输层 PDU',
      '忘记物理层最终是比特流，而非帧',
      '忽略 UDP 的 PDU 常称用户数据报 Datagram'
    ]
  },
  {
    id: 'img-net-07',
    module: 'major',
    subject: '计算机网络基础',
    chapter: 'ch-net-3',
    knowledgePoint: '子网划分',
    type: 'single',
    typeLabel: '单选',
    difficulty: 3,
    difficultyLabel: '较难',
    stem: `如下图，将 192.168.1.0／24 划分为 4 个子网，每个子网至少容纳 50 台主机。应选用的子网掩码是（ ）。<br><svg width='260' height='132' xmlns='http://www.w3.org/2000/svg'><rect width='260' height='132' fill='#fafafa'/><rect x='20' y='10' width='220' height='24' fill='#e3f2fd' stroke='#333'/><text x='70' y='26' font-size='11'>192.168.1.0/24（256 地址）</text><line x1='130' y1='34' x2='130' y2='48' stroke='#333' stroke-width='1.5'/><line x1='45' y1='48' x2='215' y2='48' stroke='#333' stroke-width='1.5'/><line x1='45' y1='48' x2='45' y2='58' stroke='#333' stroke-width='1.5'/><line x1='102' y1='48' x2='102' y2='58' stroke='#333' stroke-width='1.5'/><line x1='158' y1='48' x2='158' y2='58' stroke='#333' stroke-width='1.5'/><line x1='215' y1='48' x2='215' y2='58' stroke='#333' stroke-width='1.5'/><rect x='20' y='58' width='50' height='40' fill='#fff3e0' stroke='#333'/><text x='24' y='75' font-size='9'>.0/26</text><text x='24' y='90' font-size='8'>62主机</text><rect x='77' y='58' width='50' height='40' fill='#fff3e0' stroke='#333'/><text x='81' y='75' font-size='9'>.64/26</text><text x='81' y='90' font-size='8'>62主机</text><rect x='134' y='58' width='50' height='40' fill='#fff3e0' stroke='#333'/><text x='138' y='75' font-size='9'>.128/26</text><text x='138' y='90' font-size='8'>62主机</text><rect x='191' y='58' width='50' height='40' fill='#fff3e0' stroke='#333'/><text x='195' y='75' font-size='9'>.192/26</text><text x='195' y='90' font-size='8'>62主机</text><text x='30' y='118' font-size='9'>借 2 位主机位作子网位：/24 → /26，块大小 64</text></svg>`,
    options: ['255.255.255.192（/26）', '255.255.255.128（/25）', '255.255.255.224（/27）', '255.255.255.0（/24）'],
    answer: '255.255.255.192（/26）',
    analysis: '【审题】/24 划 4 个子网、每子网≥50 主机，选掩码。【步骤】① 子网数 2^n≥4 → 借 n=2 位，前缀 24+2=26。② /26 掩码末字节 11000000=192，即 255.255.255.192，块大小 64。③ 每子网主机位 32-26=6，可用主机 2^6-2=62≥50，满足。④ 排除：/25 只能分 2 个子网；/27 每子网 2^5-2=30 台不足 50；/24 不分子网。【答案】255.255.255.192（/26，选项 A）。【易错】只按子网数选 /26 却忽略主机数（本题两者都满足）；把 /27 的 30 台误当 ≥50；忘记减网络地址与广播地址。',
    tags: ['带图', '子网划分', 'CIDR'],
    source: '带图题',
    score: 6,
    steps: [
      '【秒懂考点】4 个子网需借 2 位 → /26，掩码 255.255.255.192，每子网 62 可用主机',
      '【第一步：定子网位】2^n≥4，n=2，前缀 24+2=26',
      '【第二步：算掩码】/26 末字节 11000000=192',
      '【第三步：验主机数】主机位 6 位，2^6-2=62≥50，满足',
      '【第四步：排除】/25 仅 2 子网；/27 仅 30 主机；/24 不划分',
      '【答案】255.255.255.192（/26）（A）'
    ],
    pitfalls: [
      '只看子网数选掩码，未同时校验每子网主机数',
      '误选 /27：每子网仅 30 台可用，不足 50',
      '忘记减去网络地址和广播地址（2^h-2）',
      '把块大小 64 与可用主机 62 混淆'
    ]
  },
  {
    id: 'img-net-08',
    module: 'major',
    subject: '计算机网络基础',
    chapter: 'ch-net-5',
    knowledgePoint: 'TCP断开连接',
    type: 'single',
    typeLabel: '单选',
    difficulty: 3,
    difficultyLabel: '较难',
    stem: `如下图 TCP 四次挥手时序，A 为主动关闭方。图中第②步（B 收到 A 的 FIN 后回复）报文的标志位主要是（ ）。<br><svg width='260' height='178' xmlns='http://www.w3.org/2000/svg'><rect width='260' height='178' fill='#fafafa'/><line x1='70' y1='22' x2='70' y2='162' stroke='#333' stroke-width='1.5'/><line x1='190' y1='22' x2='190' y2='162' stroke='#333' stroke-width='1.5'/><text x='52' y='16' font-size='11'>A 主动</text><text x='176' y='16' font-size='11'>B 被动</text><line x1='70' y1='46' x2='184' y2='46' stroke='#333' stroke-width='2'/><polygon points='178,42 186,46 178,50' fill='#333'/><text x='92' y='40' font-size='10'>① FIN,ACK</text><line x1='190' y1='76' x2='76' y2='76' stroke='#333' stroke-width='2'/><polygon points='82,72 74,76 82,80' fill='#333'/><text x='96' y='70' font-size='10'>② ACK</text><line x1='190' y1='106' x2='76' y2='106' stroke='#333' stroke-width='2'/><polygon points='82,102 74,106 82,110' fill='#333'/><text x='96' y='100' font-size='10'>③ FIN,ACK</text><line x1='70' y1='136' x2='184' y2='136' stroke='#333' stroke-width='2'/><polygon points='178,132 186,136 178,140' fill='#333'/><text x='92' y='130' font-size='10'>④ ACK</text></svg>`,
    options: ['ACK', 'FIN', 'SYN', 'PSH'],
    answer: 'ACK',
    analysis: '【审题】四次挥手时序，第②步是 B 收到 A 的 FIN 后回的确认报文。【过程】① A→B：FIN=1、ACK=1，请求关闭 A→B 方向；② B→A：ACK=1，确认收到 FIN（此时 B 可能还有数据要发，故 ACK 与自己的 FIN 分开）；③ B→A：FIN=1、ACK=1，B 数据发完后请求关闭 B→A 方向；④ A→B：ACK=1，确认，A 进入 TIME_WAIT 等待 2MSL。【答案】ACK（选项 A）。【易错】把第②步当成 FIN（FIN 是第③步 B 主动关闭时才发）；与三次握手的 SYN 混淆；误以为四次挥手可合并为三次（若 B 无剩余数据，ACK 与 FIN 可能合并，但标准流程仍分四步）。',
    tags: ['带图', 'TCP', '四次挥手'],
    source: '带图题',
    score: 6,
    steps: [
      '【秒懂考点】四次挥手 FIN→ACK→FIN→ACK；第②步是对 A 的 FIN 的确认，标志位 ACK',
      '【第一步：看方向】第②步箭头 B→A，是被动方 B 对主动方 FIN 的应答',
      '【第二步：定标志】确认报文置 ACK=1，此时 B 尚未发自己的 FIN',
      '【第三步：区分③】B 数据发完后第③步才发 FIN,ACK',
      '【答案】ACK（A）'
    ],
    pitfalls: [
      '把第②步误判为 FIN：B 的 FIN 在第③步',
      '与三次握手的 SYN 混淆：挥手用 FIN 而非 SYN',
      '认为 ACK 与 FIN 一定合并：标准四次挥手中 B 先 ACK 后 FIN',
      '忽略 TIME_WAIT 与 2MSL 的作用（可靠关闭、防止旧报文干扰）'
    ]
  },
  {
    id: 'img-net-09',
    module: 'major',
    subject: '计算机网络基础',
    chapter: 'ch-net-2',
    knowledgePoint: '数据链路层',
    type: 'single',
    typeLabel: '单选',
    difficulty: 2,
    difficultyLabel: '中等',
    stem: `如下图以太网 II 帧结构，其中用于标识帧承载的上层协议类型（如 0x0800 表示 IPv4、0x0806 表示 ARP）的字段是（ ）。<br><svg width='280' height='92' xmlns='http://www.w3.org/2000/svg'><rect width='280' height='92' fill='#fafafa'/><rect x='4' y='28' width='64' height='34' fill='#e3f2fd' stroke='#333'/><text x='10' y='43' font-size='9'>目的MAC</text><text x='16' y='56' font-size='8'>6字节</text><rect x='68' y='28' width='64' height='34' fill='#e3f2fd' stroke='#333'/><text x='74' y='43' font-size='9'>源MAC</text><text x='80' y='56' font-size='8'>6字节</text><rect x='132' y='28' width='48' height='34' fill='#fff3e0' stroke='#333'/><text x='138' y='43' font-size='9'>类型</text><text x='138' y='56' font-size='8'>2字节</text><rect x='180' y='28' width='60' height='34' fill='#f3e5f5' stroke='#333'/><text x='186' y='43' font-size='9'>数据</text><text x='184' y='56' font-size='8'>46-1500B</text><rect x='240' y='28' width='36' height='34' fill='#eceff1' stroke='#333'/><text x='244' y='43' font-size='9'>FCS</text><text x='246' y='56' font-size='8'>4B</text><text x='30' y='80' font-size='9'>帧头 14 字节 = 目的MAC6 + 源MAC6 + 类型2</text></svg>`,
    options: ['类型字段（EtherType）', '目的 MAC 地址', '源 MAC 地址', '帧校验序列 FCS'],
    answer: '类型字段（EtherType）',
    analysis: '【审题】以太网 II 帧中标识上层协议的字段。【结构】帧头 14 字节：目的 MAC（6B）+源 MAC（6B）+类型（2B）；随后数据载荷（46~1500B）；末尾 FCS（4B）校验。【分步推导】① 类型字段 EtherType 取值标识载荷协议：0x0800=IPv4、0x0806=ARP、0x86DD=IPv6。② 目的/源 MAC 用于链路层寻址。③ FCS 用于差错校验，不标识协议。【答案】类型字段（EtherType，选项 A）。【易错】把源/目的 MAC 当协议标识；把 FCS 当类型；混淆以太网 II 与 802.3 帧（后者类型字段位置为长度字段）。',
    tags: ['带图', '以太网帧', 'MAC'],
    source: '带图题',
    score: 5,
    steps: [
      '【秒懂考点】EtherType 类型字段标识上层协议：0x0800=IPv4、0x0806=ARP',
      '【第一步：定位帧头】目的MAC6+源MAC6+类型2，共 14 字节',
      '【第二步：辨字段作用】MAC 负责寻址，类型负责协议复用，FCS 负责校验',
      '【第三步：排除】目的/源 MAC、FCS 均不标识上层协议',
      '【答案】类型字段（EtherType）（A）'
    ],
    pitfalls: [
      '把 MAC 地址字段误当协议类型',
      '把 FCS 校验字段当成类型字段',
      '混淆以太网 II 与 IEEE 802.3：后者该位置是长度字段',
      '记反常见 EtherType：0x0800 是 IPv4、0x0806 是 ARP'
    ]
  }
];

const BATCH = subjectArg === 'net' ? NET_QUESTIONS : EE_QUESTIONS;

function main() {
  if (!BANK_FILE[subjectArg]) {
    console.error('未知 --subject，仅支持 ee / net');
    process.exit(2);
  }
  let src = fs.readFileSync(FILE, 'utf8');
  const existing = new Set([...src.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]));
  const todo = BATCH.filter((q) => !existing.has(q.id));
  const skipped = BATCH.filter((q) => existing.has(q.id));

  console.log(`[#30] subject=${subjectArg} file=${path.basename(FILE)}`);
  console.log(`  批次 ${BATCH.length} 题；已存在跳过 ${skipped.length}；待写入 ${todo.length}`);
  if (skipped.length) console.log('  跳过(已存在): ' + skipped.map((q) => q.id).join(', '));
  if (!todo.length) {
    console.log('  无新题需要写入（幂等）。');
    return;
  }

  const lines = todo.map((q) => '  window.STUDY_DATA.questions.push(' + JSON.stringify(q) + ');');
  const block = lines.join('\n') + '\n';

  const iifeMatch = src.match(/^}\)\(\);\s*$/m);
  let next;
  let mode;
  if (iifeMatch) {
    const idx = iifeMatch.index;
    next = src.slice(0, idx) + block + src.slice(idx);
    mode = 'IIFE 闭合前插入';
  } else {
    next = src.replace(/\s*$/, '') + '\n' + block;
    mode = '文件末尾追加（未发现 IIFE 闭合）';
  }
  console.log('  写入方式: ' + mode);
  console.log('  待写入 id: ' + todo.map((q) => q.id).join(', '));

  if (!WRITE) {
    console.log('  [dry-run] 未写盘。确认无误后加 --write。');
    return;
  }

  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const backup = `/tmp/add-img-apply-${subjectArg}-${ts}.js`;
  fs.writeFileSync(backup, src);
  fs.writeFileSync(FILE, next);
  try {
    execFileSync('node', ['--check', FILE], { stdio: 'pipe' });
    console.log(`  已写盘并通过 node --check；备份: ${backup}`);
  } catch (e) {
    fs.writeFileSync(FILE, src); // 回滚
    console.error('  node --check 失败，已回滚。错误：\n' + (e.stderr ? e.stderr.toString() : e.message));
    process.exit(1);
  }
}

main();
