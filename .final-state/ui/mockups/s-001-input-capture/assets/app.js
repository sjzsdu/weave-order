(function () {
  'use strict';

  var app = document.getElementById('app');
  var toast = document.getElementById('toast');
  var toastTimer = null;

  var badge = document.getElementById('stateBadge');
  var customerInput = document.getElementById('customerInput');
  var sampleInput = document.getElementById('sampleInput');
  var qtyInput = document.getElementById('qtyInput');

  var srcCustomer = document.getElementById('srcCustomer');
  var srcSample = document.getElementById('srcSample');
  var srcQty = document.getElementById('srcQty');

  var statCustomer = document.getElementById('statCustomer');
  var statSample = document.getElementById('statSample');
  var statSampleText = document.getElementById('statSampleText');
  var statQty = document.getElementById('statQty');
  var reviewBtn = document.getElementById('reviewBtn');

  var ambiguityHint = document.getElementById('ambiguityHint');
  var candidates = Array.prototype.slice.call(document.querySelectorAll('.cand'));

  var gateNote = document.getElementById('gateNote');
  var continueBtn = document.getElementById('continueBtn');
  var attachBtn = document.getElementById('attachBtn');
  var draftBtn = document.getElementById('draftBtn');

  var ctxChips = document.getElementById('ctxChips');
  var ctxEmpty = document.getElementById('ctxEmpty');
  var ctxTemplate = ctxChips.innerHTML;

  var missCustomer = document.getElementById('missCustomer');
  var missCustomerIc = document.getElementById('missCustomerIc');
  var missCustomerVal = document.getElementById('missCustomerVal');
  var missCustomerTail = document.getElementById('missCustomerTail');

  var missSample = document.getElementById('missSample');
  var missSampleIc = document.getElementById('missSampleIc');
  var missSampleVal = document.getElementById('missSampleVal');
  var missSampleTail = document.getElementById('missSampleTail');

  var missQty = document.getElementById('missQty');
  var missQtyIc = document.getElementById('missQtyIc');
  var missQtyVal = document.getElementById('missQtyVal');
  var missQtyTail = document.getElementById('missQtyTail');
  var missNote = document.getElementById('missNote');

  var targetState = document.getElementById('targetState');
  var targetCustomer = document.getElementById('targetCustomer');

  var demo = {
    pending: {
      ambiguous: true,
      selectedCand: null,
      customer: '苏州云锦服饰有限公司',
      customerHuman: false,
      sample: '全棉斜纹 40S',
      sampleReview: true,
      sampleHuman: false,
      qty: '200',
      qtyHuman: false
    },
    need: {
      ambiguous: false,
      selectedCand: 'a',
      customer: '苏州云锦服饰有限公司',
      customerHuman: true,
      sample: '全棉斜纹 40S',
      sampleReview: false,
      sampleHuman: true,
      qty: '',
      qtyHuman: false
    },
    done: {
      ambiguous: false,
      selectedCand: 'a',
      customer: '苏州云锦服饰有限公司',
      customerHuman: true,
      sample: '全棉斜纹 40S',
      sampleReview: false,
      sampleHuman: true,
      qty: '200',
      qtyHuman: false
    }
  };

  var st = {};

  function showToast(html) {
    toast.innerHTML = html;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 3200);
  }

  function setChip(el, kind, label) {
    el.className = 'src ' + kind;
    el.textContent = label;
  }

  function setStat(el, kind, text) {
    el.className = 'fstat' + (kind ? ' ' + kind : '');
    el.textContent = text;
  }

  function present() {
    return {
      customer: !!st.customer.trim() && !st.ambiguous,
      sample: !!st.sample.trim(),
      qty: !!st.qty.trim()
    };
  }

  function setMissRow(row, ic, val, tail, state, valueText, tailText) {
    row.classList.toggle('bad', state === 'bad');
    ic.className = 'miss-ic ' + state;
    ic.textContent = state === 'ok' ? '✓' : (state === 'warn' ? '!' : '×');
    val.textContent = valueText;
    tail.className = 'miss-tail ' + (state === 'ok' ? 'ok' : 'amber');
    tail.textContent = tailText;
  }

  function updateDerived() {
    var p = present();
    var ready = p.customer && p.sample && p.qty && !st.sampleReview;

    var label;
    var cls;
    if (st.ambiguous) {
      label = '待决定';
      cls = 'wait';
    } else if (!p.customer || !p.sample || !p.qty || st.sampleReview) {
      label = '待补充';
      cls = 'need';
    } else {
      label = '已完成';
      cls = 'done';
    }
    badge.className = 'badge ' + cls;
    badge.textContent = label;

    setChip(srcCustomer, st.customerHuman ? 'human' : 'original', st.customerHuman ? '人工' : '原文');
    setChip(srcSample, st.sampleHuman ? 'human' : 'guess', st.sampleHuman ? '人工' : '推测');
    setChip(srcQty, st.qtyHuman ? 'human' : 'original', st.qtyHuman ? '人工' : '原文');

    setStat(statCustomer, st.ambiguous ? 'amber' : 'ok', st.ambiguous ? '歧义 · 未选定' : '已选定');

    statSample.className = 'fstat ' + (st.sampleReview ? 'amber' : 'ok');
    statSampleText.textContent = st.sampleReview ? '待核对' : '已核对';
    reviewBtn.hidden = !st.sampleReview;

    setStat(statQty, p.qty ? 'ok' : '', p.qty ? '已识别' : '未填写');

    candidates.forEach(function (btn) {
      var on = st.selectedCand === btn.getAttribute('data-cand');
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    ambiguityHint.hidden = !st.ambiguous;

    var count = (p.customer ? 1 : 0) + (p.sample ? 1 : 0) + (p.qty ? 1 : 0);
    var note;
    if (!p.customer) {
      note = '最小集 <b>' + count + '/3</b> · 先选定客户';
    } else if (!p.qty) {
      note = '最小集 <b>' + count + '/3</b> · 缺数量';
    } else if (st.sampleReview) {
      note = '最小集 <b>' + count + '/3</b> · 样品待核对';
    } else {
      note = '最小集 <b>3/3</b> · 可继续到报价';
    }
    gateNote.innerHTML = note;

    continueBtn.disabled = !ready;
    continueBtn.title = ready ? '进入报价草稿 S-002' : '先补齐最小集并核对样品';

    targetState.className = 'target-state ' + (ready ? 'moss' : 'faint');
    targetState.textContent = ready ? '可接续' : '待最小集';
    targetCustomer.textContent = st.customer.trim() || '待选定';

    setMissRow(
      missCustomer, missCustomerIc, missCustomerVal, missCustomerTail,
      p.customer ? 'ok' : 'bad',
      p.customer ? st.customer : (st.ambiguous ? '歧义 · 未选定' : '未填写'),
      p.customer ? '已确认' : (st.ambiguous ? '需选择' : '缺客户')
    );

    var sampleState = !p.sample ? 'bad' : (st.sampleReview ? 'warn' : 'ok');
    setMissRow(
      missSample, missSampleIc, missSampleVal, missSampleTail,
      sampleState,
      p.sample ? st.sample : '未识别',
      !p.sample ? '缺样品' : (st.sampleReview ? '待核对' : '已确认')
    );

    setMissRow(
      missQty, missQtyIc, missQtyVal, missQtyTail,
      p.qty ? 'ok' : 'bad',
      p.qty ? st.qty + ' 米' : '未填写',
      p.qty ? '已填写' : '缺数量'
    );

    missNote.textContent = ready
      ? '最小集已满足，可继续到报价。'
      : '缺项可回上下文补齐，或直接在识别字段里填写。';
  }

  function applyState(name) {
    var d = demo[name];
    st = {
      ambiguous: d.ambiguous,
      selectedCand: d.selectedCand,
      customer: d.customer,
      customerHuman: d.customerHuman,
      sample: d.sample,
      sampleReview: d.sampleReview,
      sampleHuman: d.sampleHuman,
      qty: d.qty,
      qtyHuman: d.qtyHuman
    };

    customerInput.value = st.customer;
    sampleInput.value = st.sample;
    qtyInput.value = st.qty;

    ctxChips.innerHTML = ctxTemplate;
    ctxEmpty.hidden = true;

    app.setAttribute('data-state', name);
    document.querySelectorAll('[data-state-btn]').forEach(function (btn) {
      var active = btn.getAttribute('data-state-btn') === name;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    updateDerived();
  }

  document.querySelectorAll('[data-state-btn]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      applyState(btn.getAttribute('data-state-btn'));
    });
  });

  customerInput.addEventListener('input', function () {
    st.customer = customerInput.value;
    st.customerHuman = true;
    st.ambiguous = false;
    st.selectedCand = null;
    updateDerived();
  });

  sampleInput.addEventListener('input', function () {
    st.sample = sampleInput.value;
    st.sampleHuman = true;
    st.sampleReview = false;
    updateDerived();
  });

  qtyInput.addEventListener('input', function () {
    var v = qtyInput.value.replace(/[^\d]/g, '');
    if (qtyInput.value !== v) qtyInput.value = v;
    st.qty = v;
    st.qtyHuman = true;
    updateDerived();
  });

  reviewBtn.addEventListener('click', function () {
    st.sampleReview = false;
    st.sampleHuman = true;
    updateDerived();
  });

  candidates.forEach(function (btn) {
    btn.addEventListener('click', function () {
      st.selectedCand = btn.getAttribute('data-cand');
      st.customer = btn.getAttribute('data-name');
      st.ambiguous = false;
      st.customerHuman = true;
      customerInput.value = st.customer;
      updateDerived();
    });
  });

  ctxChips.addEventListener('click', function (event) {
    var btn = event.target.closest('.ctx-x');
    if (!btn) return;
    var chip = btn.closest('.ctx');
    if (chip) chip.remove();
    if (!ctxChips.querySelector('.ctx')) ctxEmpty.hidden = false;
    showToast('已解除关联 · 不删除原资源');
  });

  draftBtn.addEventListener('click', function () {
    showToast('草稿已保存 <span class="mono">12-03 10:41</span>');
  });

  attachBtn.addEventListener('click', function () {
    showToast('已保留事项引用 <span class="mono">秋冬打样</span>');
  });

  continueBtn.addEventListener('click', function () {
    if (continueBtn.disabled) return;
    showToast('已接续到事项 · 报价草稿已创建（<span class="mono">S-002</span>）');
  });

  applyState('pending');
})();
