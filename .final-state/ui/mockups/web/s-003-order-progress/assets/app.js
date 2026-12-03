(function () {
  'use strict';

  var app = document.getElementById('app');
  var toast = document.getElementById('toast');
  var toastTimer = null;
  var shipList = document.getElementById('shipList');
  var shipCount = document.querySelector('[data-ship-count]');
  var anomalyCard = document.getElementById('anomalyCard');
  var anomalyCount = document.querySelector('[data-anomaly-count]');
  var anomalyText = document.querySelector('[data-anomaly-text]');
  var stageEl = document.querySelector('[data-stage]');
  var topSchedule = document.querySelector('[data-role="schedule"]');

  var rows = Array.prototype.slice.call(document.querySelectorAll('.trow'));

  var STATES = {
    partial: {
      stage: '部分发货',
      stats: { q: '1,000', s: '450', r: '150', un: '550', rNote: 'DRAFT / PACKED 占用未发' },
      rows: [
        { q: 600, s: 450, r: 150, un: 150, can: 0, pct: 75, act: '查看' },
        { q: 400, s: 0, r: 100, un: 400, can: 300, pct: 0, act: '安排发货', primary: true },
        { q: 120, s: 130, r: 0, un: -10, can: -10, pct: 99, flag: '超发 10 米', danger: true, act: '核对', dangerBtn: true }
      ],
      shipments: [
        { id: 'SH-251203-0002', status: 'DRAFT', cls: 'draft', qty: 100, tag: '占用未发', tagCls: 'hold' },
        { id: 'SH-251202-0001', status: 'PACKED', cls: 'packed', qty: 50, tag: '占用未发', tagCls: 'hold' },
        { id: 'SH-251128-0004', status: 'SHIPPED', cls: 'shipped', qty: 450, tag: '计入实发', tagCls: 'count' },
        { id: 'SH-251120-0003', status: 'CANCELLED', cls: 'cancel', qty: 80, tag: '不计', tagCls: 'void', note: '释放 80 米' }
      ],
      anomaly: true
    },
    full: {
      stage: '全部实发',
      stats: { q: '1,000', s: '1,000', r: '0', un: '0', rNote: '无 DRAFT / PACKED 占用' },
      rows: [
        { q: 600, s: 600, r: 0, un: 0, can: 0, pct: 100, act: '查看' },
        { q: 400, s: 400, r: 0, un: 0, can: 0, pct: 100, act: '查看' },
        { q: 120, s: 120, r: 0, un: 0, can: 0, pct: 100, act: '查看' }
      ],
      shipments: [
        { id: 'SH-251203-0002', status: 'DELIVERED', cls: 'shipped', qty: 600, tag: '计入实发', tagCls: 'count' },
        { id: 'SH-251202-0001', status: 'DELIVERED', cls: 'shipped', qty: 400, tag: '计入实发', tagCls: 'count' },
        { id: 'SH-251120-0003', status: 'CANCELLED', cls: 'cancel', qty: 80, tag: '不计', tagCls: 'void', note: '释放 80 米' }
      ],
      anomaly: false
    },
    readonly: {
      stage: '部分发货',
      stats: { q: '1,000', s: '450', r: '150', un: '550', rNote: 'DRAFT / PACKED 占用未发' },
      rows: [
        { q: 600, s: 450, r: 150, un: 150, can: 0, pct: 75, act: '查看' },
        { q: 400, s: 0, r: 100, un: 400, can: 300, pct: 0, act: '安排发货', primary: true, disabled: true },
        { q: 120, s: 130, r: 0, un: -10, can: -10, pct: 99, flag: '超发 10 米', danger: true, act: '核对', dangerBtn: true }
      ],
      shipments: [
        { id: 'SH-251203-0002', status: 'DRAFT', cls: 'draft', qty: 100, tag: '占用未发', tagCls: 'hold' },
        { id: 'SH-251202-0001', status: 'PACKED', cls: 'packed', qty: 50, tag: '占用未发', tagCls: 'hold' },
        { id: 'SH-251128-0004', status: 'SHIPPED', cls: 'shipped', qty: 450, tag: '计入实发', tagCls: 'count' },
        { id: 'SH-251120-0003', status: 'CANCELLED', cls: 'cancel', qty: 80, tag: '不计', tagCls: 'void', note: '释放 80 米' }
      ],
      anomaly: true
    }
  };

  var currentView = 'partial';

  function showToast(html) {
    toast.innerHTML = html;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 3200);
  }

  function fmt(n) {
    return String(n).replace('-', '\u2212');
  }

  function setQty(el, value) {
    el.classList.remove('neg', 'zero', 'muted');
    if (value < 0) el.classList.add('neg');
    else if (value === 0) el.classList.add('zero');
    el.innerHTML = fmt(value) + '<span class="u">米</span>';
  }

  function renderRows(state) {
    rows.forEach(function (rowEl, index) {
      var data = state.rows[index];
      if (!data) return;

      setQty(rowEl.querySelector('[data-f="q"]'), data.q);
      setQty(rowEl.querySelector('[data-f="s"]'), data.s);
      setQty(rowEl.querySelector('[data-f="r"]'), data.r);
      setQty(rowEl.querySelector('[data-f="un"]'), data.un);
      setQty(rowEl.querySelector('[data-f="can"]'), data.can);

      var bar = rowEl.querySelector('[data-f="bar"]');
      bar.style.width = data.pct + '%';
      bar.classList.toggle('danger', !!data.danger);
      bar.classList.toggle('zero', data.pct === 0);

      rowEl.querySelector('[data-f="pct"]').textContent = data.pct + '%';

      var flag = rowEl.querySelector('[data-f="flag"]');
      if (data.flag) {
        flag.textContent = data.flag;
        flag.hidden = false;
      } else {
        flag.textContent = '';
        flag.hidden = true;
      }

      var btn = rowEl.querySelector('[data-line-act]');
      btn.textContent = data.act;
      btn.className = 'mini-btn' + (data.primary ? ' primary' : '') + (data.dangerBtn ? ' danger' : '');
      btn.disabled = !!data.disabled;
      btn.title = data.disabled ? '无订单写权限' : '';
    });
  }

  function renderStats(state) {
    var q = document.querySelector('[data-stat="q"]');
    var s = document.querySelector('[data-stat="s"]');
    var r = document.querySelector('[data-stat="r"]');
    var un = document.querySelector('[data-stat="un"]');
    var note = document.querySelector('[data-stat="r-note"]');

    q.textContent = state.stats.q;
    s.textContent = state.stats.s;
    r.textContent = state.stats.r;
    un.textContent = state.stats.un;
    note.textContent = state.stats.rNote;
    r.closest('.stat').classList.toggle('hold', state.stats.r !== '0');
  }

  function renderShipments(state) {
    shipList.innerHTML = state.shipments.map(function (ship) {
      return '<div class="ship-row">' +
        '<div class="ship-top">' +
          '<span class="ship-id">' + ship.id + '</span>' +
          '<span class="sbadge ' + ship.cls + '">' + ship.status + '</span>' +
          '<button class="link" type="button" data-ship="' + ship.id + '">查看</button>' +
        '</div>' +
        '<div class="ship-bot">' +
          '<span class="ship-qty">' + ship.qty + ' 米</span>' +
          '<span class="tag ' + ship.tagCls + '">' + ship.tag + '</span>' +
          (ship.note ? '<span class="ship-note">' + ship.note + '</span>' : '') +
        '</div>' +
      '</div>';
    }).join('');
    shipCount.textContent = state.shipments.length;
  }

  function renderAnomaly(state) {
    anomalyCard.classList.toggle('ok', !state.anomaly);
    if (state.anomaly) {
      anomalyCount.textContent = '1 项';
      anomalyText.innerHTML = '行 <b>3</b> 亚麻 55S 超发 <b>10</b> 米（实发 130 / 订购 120）。暂停新建，请人工核对；不删除历史记录修平。';
    } else {
      anomalyCount.textContent = '0 项';
      anomalyText.innerHTML = '每行恰好齐量且无异常。阶段由内核推进，不在本屏推导 <b>COMPLETED</b> 或送达。';
    }
  }

  function setView(view) {
    var state = STATES[view];
    if (!state) return;
    currentView = view;
    app.setAttribute('data-view', view);

    document.querySelectorAll('[data-view-btn]').forEach(function (btn) {
      var active = btn.getAttribute('data-view-btn') === view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    stageEl.textContent = state.stage;
    renderStats(state);
    renderRows(state);
    renderShipments(state);
    renderAnomaly(state);

    if (view === 'readonly') {
      topSchedule.disabled = true;
      topSchedule.title = '无订单写权限';
    } else if (view === 'full') {
      topSchedule.disabled = true;
      topSchedule.title = '每行已齐量，无可建量';
    } else {
      topSchedule.disabled = false;
      topSchedule.title = '';
    }
  }

  function schedule() {
    if (currentView === 'readonly') {
      showToast('当前角色只读 · 无订单写权限');
      return;
    }
    if (currentView === 'full') {
      showToast('每行已齐量 · 无可建量');
      return;
    }
    showToast('进入发货准备（S-004）· 可建量 <span class="mono">300 米</span>');
  }

  document.querySelectorAll('[data-view-btn]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      setView(btn.getAttribute('data-view-btn'));
    });
  });

  topSchedule.addEventListener('click', schedule);

  var refreshBtn = document.querySelector('[data-role="refresh"]');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      showToast('订单快照已刷新 · <span class="mono">12-03 15:20</span>');
    });
  }

  rows.forEach(function (rowEl, index) {
    rowEl.querySelector('[data-line-act]').addEventListener('click', function () {
      if (index === 1) {
        schedule();
        return;
      }
      if (index === 2) {
        showToast('行 3 超发 10 米 · 已暂停新建，请人工核对');
        return;
      }
      showToast('已打开行 1 的发货记录 · <span class="mono">3 张单据</span>');
    });
  });

  shipList.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-ship]');
    if (!btn) return;
    showToast('打开发货单 <span class="mono">' + btn.getAttribute('data-ship') + '</span>');
  });

  var verifyBtn = document.querySelector('[data-role="verify"]');
  if (verifyBtn) {
    verifyBtn.addEventListener('click', function () {
      showToast('已记录核对任务 · <span class="mono">行 3</span>');
    });
  }

  var receivableBtn = document.querySelector('[data-role="receivable"]');
  if (receivableBtn) {
    receivableBtn.addEventListener('click', function () {
      showToast('应收需 <span class="mono">receivable.read</span> 权限');
    });
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') toast.classList.remove('show');
  });

  setView('partial');
})();
