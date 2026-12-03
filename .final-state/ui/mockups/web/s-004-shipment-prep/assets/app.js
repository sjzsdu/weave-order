(function () {
  'use strict';

  var app = document.getElementById('app');
  var toast = document.getElementById('toast');
  var toastTimer = null;

  var confirmOverlay = document.getElementById('confirmOverlay');
  var cancelOverlay = document.getElementById('cancelOverlay');

  var qtyInputs = Array.prototype.slice.call(document.querySelectorAll('.qty-input'));
  var lineRows = Array.prototype.slice.call(document.querySelectorAll('.line-row'));
  var boxList = document.getElementById('boxList');
  var addBoxBtn = document.querySelector('[data-role="add-box"]');
  var confirmBtn = document.querySelector('[data-role="confirm"]');

  var currentState = 'prep';
  var extraBoxes = 0;

  function fmt(n) {
    return String(Math.round(Number(n) * 1000) / 1000);
  }

  function parseQty(value) {
    var n = parseFloat(value);
    if (isNaN(n) || n < 0) return 0;
    return Math.round(n * 1000) / 1000;
  }

  function showToast(html) {
    toast.innerHTML = html;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 3200);
  }

  function readLines() {
    return lineRows.map(function (row) {
      var input = row.querySelector('.qty-input');
      return {
        row: row,
        input: input,
        name: row.getAttribute('data-name'),
        avail: Number(row.getAttribute('data-avail')),
        qty: parseQty(input.value)
      };
    });
  }

  function chunksFor(total) {
    var chunks = [];
    var remaining = total;
    while (remaining > 0.0005) {
      var take = Math.min(40, remaining);
      chunks.push(Math.round(take * 1000) / 1000);
      remaining = Math.round((remaining - take) * 1000) / 1000;
    }
    return chunks;
  }

  function activeLinesText(lines) {
    var parts = [];
    lines.forEach(function (line) {
      if (line.qty > 0) parts.push(line.name + ' ' + fmt(line.qty) + ' 米');
    });
    return parts.length ? parts.join(' · ') : '未填写数量';
  }

  function renderBoxes(chunks, total) {
    var html = '';

    chunks.forEach(function (amount, index) {
      html += '<div class="box-row">' +
        '<span class="box-dot"></span>' +
        '<div class="box-name"><b>箱 <span class="mono">' + (index + 1) + '</span></b>' +
        '<span>' + fmt(amount) + ' 米 · 已封箱</span></div>' +
        '<div class="box-bar"><i style="width:100%"></i></div>' +
        '<div class="box-scan">已扫 ' + fmt(amount) + '/' + fmt(amount) + '</div>' +
        '</div>';
    });

    for (var i = 0; i < extraBoxes; i++) {
      html += '<div class="box-row open">' +
        '<span class="box-dot open"></span>' +
        '<div class="box-name"><b>箱 <span class="mono">' + (chunks.length + i + 1) + '</span></b>' +
        '<span>待装箱 · 0 米</span></div>' +
        '<div class="box-bar"><i style="width:0%"></i></div>' +
        '<div class="box-scan">已扫 0/0</div>' +
        '</div>';
    }

    if (!html) {
      html = '<div class="box-row open">' +
        '<span class="box-dot open"></span>' +
        '<div class="box-name"><b>尚无箱记录</b><span>调整本单数量后自动按 40 米分箱</span></div>' +
        '<div class="box-bar"><i style="width:0%"></i></div>' +
        '<div class="box-scan">已扫 0/0</div>' +
        '</div>';
    }

    boxList.innerHTML = html;
    return chunks.length;
  }

  function recalc() {
    var lines = readLines();
    var total = 0;
    var capacity = 0;
    var maxDiff = 0;
    var over = false;

    lines.forEach(function (line) {
      total += line.qty;
      capacity += line.avail;
      var diff = line.qty - line.avail;
      var isOver = diff > 0.0005;
      line.row.classList.toggle('over', isOver);
      var err = line.row.querySelector('[data-line-error]');
      if (err) {
        err.textContent = isOver ? '超出可建 ' + fmt(diff) + ' 米，请调整或重读可建量' : '';
      }
      if (isOver) {
        over = true;
        maxDiff = Math.max(maxDiff, diff);
      }
    });

    total = Math.round(total * 1000) / 1000;

    var chunks = chunksFor(total);
    var packedCount = renderBoxes(chunks, total);
    var linesText = activeLinesText(lines);
    var boxesText = packedCount + ' 箱 / ' + fmt(total) + ' 米';

    document.querySelector('[data-order-total]').textContent = fmt(total);
    document.querySelector('[data-box-total]').textContent = fmt(total);
    document.querySelector('[data-box-count-label]').textContent = (packedCount + extraBoxes) + ' 箱';
    document.querySelector('[data-summary-lines]').textContent = linesText;
    document.querySelector('[data-summary-boxes]').textContent = boxesText;
    document.querySelector('[data-modal-lines]').textContent = linesText;
    document.querySelector('[data-cancel-lines]').textContent = linesText;
    document.querySelector('[data-modal-boxes]').textContent = boxesText;
    document.querySelector('[data-commit-qty]').textContent = fmt(total);
    document.querySelectorAll('[data-modal-qty]').forEach(function (el) { el.textContent = fmt(total); });
    document.querySelector('[data-cancel-qty]').textContent = fmt(total);
    document.querySelector('[data-release-qty]').textContent = fmt(total);
    document.querySelector('[data-audit-boxes]').textContent = packedCount;

    var availRow = document.querySelector('[data-check="avail"]');
    if (availRow) {
      availRow.classList.toggle('bad', over);
      availRow.querySelector('[data-check-avail]').textContent = over
        ? '超出 ' + fmt(maxDiff) + ' 米'
        : fmt(total) + ' / ' + fmt(capacity) + ' 米';
    }
    var boxesRow = document.querySelector('[data-check="boxes"]');
    if (boxesRow) boxesRow.querySelector('[data-check-boxes]').textContent = fmt(total) + ' / ' + fmt(total) + ' 米';

    var canConfirm = currentState === 'prep' && !over && total > 0;
    if (confirmBtn) {
      confirmBtn.disabled = !canConfirm;
      confirmBtn.title = over ? '存在超出可建量的行，无法确认' : (total <= 0 ? '本单数量为 0，无法确认' : '确认后计入实发并冻结记录');
    }

    return { total: total, over: over, packedCount: packedCount };
  }

  function countVisibleAudit() {
    var rows = document.querySelectorAll('.audit-row');
    var count = 0;
    rows.forEach(function (row) {
      if (window.getComputedStyle(row).display !== 'none') count++;
    });
    return count;
  }

  function setState(state) {
    currentState = state;
    app.setAttribute('data-state', state);

    document.querySelectorAll('[data-state-btn]').forEach(function (btn) {
      var active = btn.getAttribute('data-state-btn') === state;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    var editable = state === 'prep';
    qtyInputs.forEach(function (input) { input.disabled = !editable; });
    if (addBoxBtn) {
      addBoxBtn.disabled = !editable;
      addBoxBtn.title = editable ? '新建一个待装箱' : '已锁定，无法新建箱';
    }

    recalc();
    document.querySelector('[data-audit-count]').textContent = countVisibleAudit();
  }

  function openOverlay(overlay, focusSelector) {
    overlay.hidden = false;
    var target = overlay.querySelector(focusSelector);
    if (target) target.focus();
  }

  function closeOverlay(overlay) {
    overlay.hidden = true;
  }

  function closeAllOverlays() {
    closeOverlay(confirmOverlay);
    closeOverlay(cancelOverlay);
  }

  document.querySelectorAll('[data-state-btn]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      closeAllOverlays();
      setState(btn.getAttribute('data-state-btn'));
    });
  });

  qtyInputs.forEach(function (input) {
    input.addEventListener('input', function () {
      input.value = input.value.replace(/[^\d.]/g, '');
      recalc();
    });
    input.addEventListener('blur', function () {
      if (input.value === '' || isNaN(parseFloat(input.value))) {
        input.value = '0';
      } else {
        input.value = fmt(parseQty(input.value));
      }
      recalc();
    });
  });

  if (addBoxBtn) {
    addBoxBtn.addEventListener('click', function () {
      if (currentState !== 'prep') return;
      extraBoxes++;
      var result = recalc();
      showToast('已新建箱 <span class="mono">' + (result.packedCount + extraBoxes) + '</span> · 待扫码封箱');
    });
  }

  var saveBtn = document.querySelector('[data-role="save"]');
  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      recalc();
      showToast('草稿已保存 <span class="mono">SH-251203-0002</span>');
    });
  }

  if (confirmBtn) {
    confirmBtn.addEventListener('click', function () {
      if (currentState !== 'prep' || confirmBtn.disabled) return;
      recalc();
      openOverlay(confirmOverlay, '[data-role="do-confirm"]');
    });
  }

  var cancelShipBtn = document.querySelector('[data-role="cancel-ship"]');
  if (cancelShipBtn) {
    cancelShipBtn.addEventListener('click', function () {
      if (currentState !== 'prep') return;
      recalc();
      openOverlay(cancelOverlay, '[data-role="do-cancel"]');
    });
  }

  var cancelConfirmBtn = document.querySelector('[data-role="cancel-confirm"]');
  if (cancelConfirmBtn) {
    cancelConfirmBtn.addEventListener('click', function () {
      closeOverlay(confirmOverlay);
      if (confirmBtn) confirmBtn.focus();
    });
  }

  var doConfirmBtn = document.querySelector('[data-role="do-confirm"]');
  if (doConfirmBtn) {
    doConfirmBtn.addEventListener('click', function () {
      var result = recalc();
      closeOverlay(confirmOverlay);
      setState('confirmed');
      showToast('已确认 · 计入实发 ' + fmt(result.total) + ' 米');
    });
  }

  var cancelCancelBtn = document.querySelector('[data-role="cancel-cancel"]');
  if (cancelCancelBtn) {
    cancelCancelBtn.addEventListener('click', function () {
      closeOverlay(cancelOverlay);
      if (cancelShipBtn) cancelShipBtn.focus();
    });
  }

  var doCancelBtn = document.querySelector('[data-role="do-cancel"]');
  if (doCancelBtn) {
    doCancelBtn.addEventListener('click', function () {
      var result = recalc();
      closeOverlay(cancelOverlay);
      setState('cancelled');
      showToast('已取消 · 已释放 ' + fmt(result.total) + ' 米');
    });
  }

  var reprintBtn = document.querySelector('[data-role="reprint"]');
  if (reprintBtn) {
    reprintBtn.addEventListener('click', function () {
      showToast('补打已提交 <span class="mono">沿原快照 REC-8842</span>');
    });
  }

  var backBtn = document.querySelector('[data-role="back-order"]');
  if (backBtn) {
    backBtn.addEventListener('click', function () {
      showToast('返回订单 <span class="mono">SO-251128-0003</span>');
    });
  }

  [confirmOverlay, cancelOverlay].forEach(function (overlay) {
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay) closeOverlay(overlay);
    });
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      if (!confirmOverlay.hidden) closeOverlay(confirmOverlay);
      if (!cancelOverlay.hidden) closeOverlay(cancelOverlay);
    }
  });

  setState('prep');
})();
