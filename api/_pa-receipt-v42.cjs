'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {rgb, pushGraphicsState, popGraphicsState, setTextRenderingMode, TextRenderingMode,
  setLineWidth, setStrokingColor, setLineJoin, LineJoinStyle} = require('pdf-lib');
const {honorific, japaneseDate} = require('./_pa-contract-display.cjs');

const mm = n => n * 72 / 25.4;
const width = mm(210), height = mm(297), margin = mm(16), right = width - margin;
const span = right - margin, bottom = height - 58;
const ink = rgb(23/255, 46/255, 66/255), blue = rgb(0, 127/255, 237/255);
const muted = rgb(71/255, 96/255, 116/255), line = rgb(195/255, 214/255, 226/255);
const pale = rgb(241/255, 248/255, 253/255), white = rgb(1, 1, 1);

function calendarLabel(date, basis, weekday = false) {
  const label = japaneseDate(date, weekday);
  return date.slice(0, 4) === basis.slice(0, 4) ? label.replace(/^\d+年/u, '') : label;
}

function dateBand(band, basis) {
  if (!band.from) return calendarLabel(band.to, basis) + 'まで';
  return calendarLabel(band.from, basis) + '〜' + calendarLabel(band.to, basis);
}

async function layoutReceipt(doc, font, snapshot, quoteCount) {
  const {customer, estimate, terms, acceptance, case: event} = snapshot;
  const notes=snapshot.customer_acknowledgement?.special_notes;
  const inset=notes?4:0;
  const rental = terms.contract_type === 'EQUIPMENT_RENTAL';
  const agreed = Boolean(acceptance?.agreed);
  const logo = async color => doc.embedPng(fs.readFileSync(path.join(__dirname, '../img/ara-tech-logo-horizontal-' + color + '.png')));
  const [brand, issuer] = await Promise.all([logo('white'), logo('black')]);
  const measure = (value, size) => font.widthOfTextAtSize(value, size);
  let page, y;
  function text(value, x, baseline, size, bold = false, color = ink, alignRight = false) {
    if (!value) return;
    const start = alignRight ? x - measure(value, size) : x;
    if (bold) page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round),
      setLineWidth(size * 0.036), setStrokingColor(color), setTextRenderingMode(TextRenderingMode.FillAndOutline));
    page.drawText(value, {font, x: start, y: height - baseline, size, color});
    if (bold) page.pushOperators(popGraphicsState());
  }
  function rect(x, top, w, h, color) {
    page.drawRectangle({x, y: height - top - h, width: w, height: h, color});
  }
  function panel(x, top, w, h, color) {
    const r = 4.8;
    const d = 'M '+r+' 0 H '+(w-r)+' Q '+w+' 0 '+w+' '+r+' V '+(h-r)+' Q '+w+' '+h+' '+(w-r)+' '+h+
      ' H '+r+' Q 0 '+h+' 0 '+(h-r)+' V '+r+' Q 0 0 '+r+' 0 Z';
    page.drawSvgPath(d, {x, y:height-top, color, borderWidth:0.75, borderColor:line});
  }
  function image(asset, x, center, w) {
    const h = w * asset.height / asset.width;
    page.drawImage(asset, {x, y:height-center-h/2, width:w, height:h});
  }
  function wrap(value, size, maxWidth) {
    const lines = [];
    for (const paragraph of String(value || '').split(/\r?\n/u)) {
      let row = '', used = 0;
      for (const char of paragraph) {
        const advance = measure(char, size);
        if (row && used + advance > maxWidth) {
          let carry = '';
          if (/[、。，）」】％]/u.test(char) || /[（「【]$/u.test(row)) {
            const chars = Array.from(row);
            carry = chars.pop();
            row = chars.join('');
          }
          lines.push(row);
          row = carry;
          used = measure(row, size);
        }
        row += char;
        used += advance;
      }
      lines.push(row);
    }
    return lines;
  }
  function nextPage() {
    page = doc.addPage([width, height]);
    rect(0, 0, width, margin, blue);
    image(brand, margin, margin/2, mm(43));
    text(agreed ? '正式受注成立　／　お客様控え' : '申込前', right, 26, 9, true, white, true);
    y = 72;
  }
  function ensure(space) {
    if (y + space > bottom) nextPage();
  }
  function heading(label, x) {
    rect(x, y, 3, 14, blue);
    text(label, x+11, y+11, 12, true);
  }
  nextPage();
  text(terms.confirmation_title, margin, 92, 20, true);
  text('このたびはARA-TECHへご依頼いただき、ありがとうございます。', margin, 112, 9, false, muted);
  image(issuer, right-mm(32), 142, mm(32));
  text('担当　荒殿 竜一（アラドノ）', right, 163, 9, false, muted, true);
  y = 144;
  const company = [customer.organization, customer.department].filter(Boolean).join('　');
  for (const row of wrap(company, 10, span-145)) {
    ensure(18);
    text(row, margin, y, 10);
    y += 20;
  }
  for (const row of wrap(honorific(customer.contact_name || customer.display_name), 14, span-145)) {
    ensure(20);
    text(row, margin, y, 14, true);
    y += 21;
  }
  y += 8-inset;
  const start = terms.cancellation_basis_date, end = terms.payment_basis_date;
  const eventDay = [japaneseDate(event.event_date), event.event_time].filter(Boolean).join(' ');
  const rows = [
    ['', event.event_name, 12.5, true],
    ...(rental ? [['レンタル期間', japaneseDate(start)+'〜'+calendarLabel(end, start, true), 10, true]] : []),
    ['開催日', eventDay, 10, !rental],
    ...(!rental ? [['業務区分', 'PA・現場技術業務', 10]] : []),
    ['会場', event.venue, 10],
    [rental ? '機材・付帯業務' : '対象業務', '別紙お見積書のとおり', 10]
  ];
  const blocks = rows.map(([label, value, size, bold]) => {
    const offset = label ? mm(32) : 0;
    const lines = wrap(value, size, span - mm(8) - offset);
    return {label, lines, offset, size, bold, h:(label ? 30 : 43)-inset + (lines.length-1)*size*1.5};
  });
  const boxHeight = blocks.reduce((total, block) => total+block.h, 40);
  ensure(Math.min(boxHeight+24, bottom-72));
  heading('ご依頼内容', margin);
  y += 24;
  const fits = y + boxHeight <= bottom;
  if (fits) panel(margin, y, span, boxHeight, white);
  for (const block of blocks) {
    if (!fits) ensure(block.h);
    if (block.label) rect(margin, y, span, 0.65, line);
    const step = block.size * 1.5;
    y += (block.label ? 19 : 26)-inset/2;
    text(block.label, margin+12, y, 9, false, muted);
    for (const row of block.lines) {
      ensure(2);
      text(row, margin+12+block.offset, y, block.size, block.bold);
      y += step;
    }
    y += (block.label ? 11 : 17)-inset/2 - step;
  }
  ensure(40);
  rect(margin+0.5, y, span-1, 39, pale);
  rect(margin, y, span, 0.75, line);
  const quoteBox = {page, y};
  const money = Number(estimate.amount_minor).toLocaleString('ja-JP')+'円';
  text(money, right-12, y+26, 14, true, ink, true);
  text('ご依頼金額（税込）', right-26-measure(money,14), y+25, 9, false, muted, true);
  if (notes) {
    const lines=wrap(notes,10,span-24);
    y+=50;
    ensure(44);
    heading('特記事項',margin);
    y+=19;
    for(const row of lines){
      ensure(15);
      text(row,margin+12,y+11,10);
      y+=15;
    }
    y+=12;
  } else y += 66;
  ensure(notes?214:248);
  const leftWidth = mm(96), payX = margin + leftWidth + mm(7), payWidth = right-payX;
  heading('キャンセル・変更条件', margin);
  heading('お支払期限', payX);
  y += 24;
  const top = y;
  const table = [['時期','今回の日付','料率'], ...terms.cancellation_bands.map(band =>
    [band.label, dateBand(band,start), band.rate ? band.rate+'%' : '無料'])];
  for (const [index, [label, dates, rate]] of table.entries()) {
    const size = index ? 9.4 : 8.6;
    const dateLines = wrap(dates, size, leftWidth-126);
    const h = 27-inset + (dateLines.length-1)*13;
    if (!index) rect(margin, y, leftWidth, h, rgb(0.93,0.965,0.99));
    text(label, margin+4, y+17, size, !index);
    dateLines.forEach((row,i)=>text(row, margin+85, y+17+i*13, size, !index));
    text(rate, margin+leftWidth-5, y+17, size, true, ink, true);
    y += h;
    rect(margin, y, leftWidth, 0.65, line);
  }
  const basis = (rental ? 'レンタル開始日' : 'イベント開催日')+'（'+calendarLabel(start,start)+'）';
  y += 19-inset;
  for (const row of wrap(basis+'を基準に、正式受注成立後のキャンセル料を算定します。詳しくは第2条をご覧ください。',8.6,leftWidth)) {
    text(row, margin, y, 8.6, false, muted);
    y += 14;
  }
  panel(payX, top, payWidth, 80, pale);
  rect(payX, top+3, 1.5, 74, blue);
  text(japaneseDate(terms.payment_due_date), payX+12, top+27, 13, true);
  const custom = terms.payment_due_basis === 'approved_exact_date';
  const rule = rental ? '契約上のレンタル終了日から14日以内。' : 'イベント終了日から14日以内。';
  text(custom ? '個別に合意した支払期限です。' : rule, payX+12, top+51, 8.6, false, muted);
  if (!custom) text('金融機関の休業日は翌営業日に繰り越します。', payX+12, top+65, 8.6, false, muted);
  text('お支払いについては第'+(rental ? 7 : 5)+'条をご覧ください。', payX, top+100, 8.6, false, muted);
  y += notes ? 3 : 11;
  function detail(value) {
    for (const row of wrap(value, 9.4, span-24)) {
      ensure(18);
      text(row, margin+12, y+12, 9.4);
      y += 17;
    }
  }
  if (terms.payment_approval?.text) detail('個別支払条件　'+terms.payment_approval.text);
  const status = agreed
    ? ['確認者氏名　'+acceptance.confirmer_name, '確認日時　'+(snapshot.confirmed_at_jst || acceptance.confirmed_at)]
    : ['次ページからの'+(rental ? 'ご利用条件' : 'ご依頼条件')+'と別紙のお見積書をご確認ください。','この書類の閲覧だけでお申し込みが確定することはありません。'];
  const lines = status.flatMap(row=>wrap(row,9.4,span-24));
  const statusHeight = (notes?39:46) + 17*lines.length;
  ensure(statusHeight);
  rect(margin, y, span, statusHeight, rgb(0.968,0.98,0.99));
  rect(margin, y, span, 1.5, blue);
  text(agreed ? '正式なご依頼を承りました' : 'お申し込み前のご確認', margin+12, y+(notes?21:26), 11, true);
  lines.forEach((row,i)=>text(row, margin+12, y+(notes?40:47)+i*17, 9.4));
  y += statusHeight+4;
  detail('対象見積　'+estimate.original_filename);

  const [title, ...paragraphs] = terms.terms_text.trimEnd().split('\n\n');
  const size = rental ? 9.3 : 10.5, leading = rental ? 14 : 18.9;
  function conditionsPage() {
    nextPage();
    text(title, margin, 84, 16, true);
    y = 103;
  }
  conditionsPage();
  for (const [index, paragraph] of paragraphs.entries()) {
    const article = paragraph.match(/^(第\d+条｜)(.+)$/u);
    if (article) {
      if (y > 103) y += 9;
      // Keep complete articles together when one sheet can hold them.
      let articleHeight = 22;
      for (let i=index+1; i<paragraphs.length && !/^第\d+条｜/u.test(paragraphs[i]); i++) {
        articleHeight += paragraphs[i].startsWith('31日前まで：') ? 31 : wrap(paragraphs[i],size,span).length*leading+4.7;
      }
      if (y + Math.min(articleHeight, bottom-103) > bottom) conditionsPage();
      rect(margin, y+2, 2, 11, blue);
      text(article[1], margin+8, y+11, 9, true, rgb(0,0.37,0.68));
      text(article[2], margin+49, y+11, 11.6, true);
      const x = margin + 58 + measure(article[2],11.6);
      rect(x, y+6, right-x, 0.6, line);
      y += 22;
    } else if (paragraph.startsWith('31日前まで：')) {
      if (y+26 > bottom) conditionsPage();
      rect(margin, y, span, 26, pale);
      paragraph.split('\n').forEach((item,i)=>text(item, margin+(i+0.5)*span/4-measure(item,9)/2, y+17, 9));
      y += 31;
    } else {
      for (const row of wrap(paragraph,size,span)) {
        if (y+leading > bottom) conditionsPage();
        text(row, margin, y+size, size);
        y += leading;
      }
      y += 4.7;
    }
  }
  const first = doc.getPageCount()+1, total = first+quoteCount-1;
  page = quoteBox.page;
  const version = 'お見積書　第'+estimate.revision_number+'版';
  text(version, margin+12, quoteBox.y+25, 10);
  text('別紙 '+first+(quoteCount > 1 ? '〜'+total : '')+'ページ', margin+22+measure(version,10), quoteBox.y+25, 9, false, muted);
  for (const [i, sheet] of doc.getPages().entries()) {
    page = sheet;
    rect(margin, height-47, span, 0.7, line);
    text('ARA-TECH　　'+terms.terms_version, margin, height-28, 8.3, false, muted);
    text(String(i+1).padStart(2,'0')+'　/　'+String(total).padStart(2,'0'), right, height-28, 8.3, true, muted, true);
  }
}

module.exports = {layoutReceipt};
