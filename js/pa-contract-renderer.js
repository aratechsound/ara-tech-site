(() => {
    "use strict";
    const byId = (id) => document.getElementById(id);
    const date = (value) => new Date(`${value}T00:00:00Z`).toLocaleDateString("ja-JP", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric", weekday: "short" });
    const money = (value, currency = "JPY") => `${new Intl.NumberFormat("ja-JP", { style: "currency", currency, currencyDisplay: "symbol", maximumFractionDigits: 0 }).format(Number(value))}（税込）`;
    const short = (value) => { const [year, month, day] = String(value).split("-"); return `${year}/${month}/${day}`; };
    const withHonorific = (value) => /様\s*$/u.test(String(value || "")) ? String(value) : `${String(value || "")} 様`;
    const addPair = (root, label, value) => { const term = document.createElement("dt"), description = document.createElement("dd"); term.textContent = label; description.textContent = value || "—"; root.append(term, description); };
    const fill = (snapshot) => {
        const event = snapshot.case, customer = snapshot.customer, estimate = snapshot.estimate, terms = snapshot.terms;
        const profiled = Boolean(terms.contract_type);
        const rental = terms.contract_type === 'EQUIPMENT_RENTAL';
        const title = document.querySelector('.intro h1');
        if (title) title.textContent = profiled ? terms.confirmation_title : '正式受注確認';
        const action = rental ? 'この内容で機材レンタルを申し込む' : 'この内容で正式に依頼する';
        byId('submit').textContent = action;
        byId('dialog-accept').textContent = action;
        byId('dialog-title').textContent = rental ? '機材レンタルの最終確認' : '正式依頼の最終確認';
        byId('save-receipt').textContent = (profiled ? terms.confirmation_title : '正式受注確認書') + 'PDFを保存';
        byId('accepted-title').textContent = rental ? '機材レンタルの確認が完了しました' : '正式受注の確認が完了しました';
        byId("event").textContent = event.event_name;
        byId("datetime").textContent = date(event.event_date) + (event.event_time ? ` ${event.event_time}` : "");
        byId("organization").textContent = [customer.organization, customer.department].filter(Boolean).join(" ") || customer.display_name;
        byId("contact").textContent = withHonorific(customer.contact_name || customer.display_name);
        byId("quote-version").textContent = `見積 第${estimate.revision_number || "—"}版`;
        byId("quote-filename").textContent = estimate.original_filename;
        byId("amount").textContent = money(estimate.amount_minor, estimate.currency);
        const agreement = byId("agree")?.nextElementSibling;
        if (agreement && profiled) agreement.textContent = '対象見積書と「' + terms.terms_title + '」の全文を確認し、同意したうえで' + (rental ? '機材レンタルを申し込みます。' : '正式に依頼します。');
        else if (agreement && snapshot.confirmation_mode === "DIRECT_CONFIRM_WITH_ESTIMATE") agreement.textContent = "上記の対象見積版・金額、ご依頼内容、キャンセル・変更条件、お支払条件およびその他の正式受注条件を確認し、同意したうえで正式に依頼します。";
        const conditions = byId("conditions"), details = byId("condition-details-list");
        conditions.replaceChildren(); details.replaceChildren();
        const quoteScope = snapshot.customer_acknowledgement?.quote_scope;
        if (quoteScope?.source === "bound_estimate" && quoteScope.sha256 === estimate.sha256) {
            addPair(conditions, "対象業務", "対象見積書記載の業務");
            if (rental) addPair(conditions, 'レンタル期間', date(terms.cancellation_basis_date) + '〜' + date(terms.payment_basis_date));
            else if (!profiled && quoteScope.rental_period) addPair(conditions, "レンタル期間", quoteScope.rental_period);
        } else {
            addPair(conditions, "対象業務", event.service_scope);
        }
        const notes = snapshot.customer_acknowledgement?.special_notes;
        if (profiled && notes) {
            addPair(conditions, '特記事項', notes);
            conditions.lastElementChild.classList.add('multiline');
        }
        addPair(conditions, "対象見積", `第${estimate.revision_number || "—"}版／${estimate.original_filename}`);
        byId('other-conditions').querySelector('summary').firstChild.textContent = profiled ? terms.terms_title + 'の全文を確認する ' : 'その他の条件を確認する ';
        if (profiled) {
            addPair(conditions, '適用条件', terms.terms_title);
            addPair(conditions, 'キャンセル基準日', date(terms.cancellation_basis_date));
            addPair(details, '規約全文', terms.terms_text);
            details.lastElementChild.classList.add('multiline');
        } else {
        addPair(conditions, "請求書", terms.invoice_terms || "原則PDFにてご案内いたします。所定の会計手続きがある場合は事前にご相談ください。");
        addPair(conditions, "振込手数料", terms.transfer_fee_terms || "恐れ入りますが、お客様にてご負担をお願いいたします。");
        addPair(details, "天候・日程変更", terms.weather_change_terms || "天候や主催者様のご事情による変更・中止については、状況を確認のうえご相談させていただきます。");
        const labels = { "担当者・機材について": "担当者・機材", "内容変更について": "内容変更", "主催者様にお願いする事項": "主催者へのお願い", "安全上の対応": "安全", "持込音源・機材について": "特殊音源・機材", "責任について": "責任" };
        for (const section of terms.other_terms_sections || []) addPair(details, labels[section.title] || section.title, section.text);
        }
        const bands = byId("cancel-bands"); bands.replaceChildren();
        if (terms.cancellation_bands?.length) {
            bands.hidden = false;
            for (const band of terms.cancellation_bands) { const cell = document.createElement("div"), label = document.createElement("span"), rate = document.createElement("strong"), dates = document.createElement("small"); label.textContent = band.label; rate.textContent = band.rate === 0 ? "無料" : `${band.rate}%`; dates.textContent = (band.from ? `${short(band.from)}〜` : "〜") + short(band.to); cell.append(label, rate, dates); bands.append(cell); }
            byId("cancel-text").hidden = true;
        } else { bands.hidden = true; byId("cancel-text").hidden = false; byId("cancel-text").textContent = terms.cancellation_terms; }
        byId("weather").hidden = profiled;
        byId("weather").textContent = terms.weather_change_terms || "天候・会場事情・日程変更など、通常のキャンセルとは異なる事情がある場合は、一律に判断せず状況を確認のうえご相談させていただきます。";
        byId("due-date").textContent = terms.payment_due_date ? date(terms.payment_due_date) : "個別の合意条件";
        byId("payment-summary").textContent = terms.payment_summary || terms.banking_day_treatment || terms.payment_terms;
        byId("payment-consult").parentElement.hidden = profiled;
        byId("payment-consult").textContent = terms.payment_consult_terms || "行政機関・法人・団体等の所定のお手続きにより、お支払時期の調整が必要な場合は事前にご相談ください。可能な範囲で対応いたします。";
        byId("confirmer").value = customer.contact_name || "";
    };
    window.PAContractRenderer = Object.freeze({ addPair, date, fill, money, withHonorific });
})();
