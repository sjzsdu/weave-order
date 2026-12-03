(function () {
  'use strict';

  var app = document.getElementById('app');
  var toast = document.getElementById('toast');
  var toastTimer = null;
  var overlay = document.getElementById('confirmOverlay');
  var modalTotal = document.querySelector('[data-modal-total]');
  var shareBtn = document.querySelector('[data-role="share"]');
  var priceInputs = Array.prototype.slice.call(document.querySelectorAll('.price-input'));
  var reasonInput = document.getElementById('reasonInput');
  var currentView = 'draft';

  function money(n) {
    return '¥' + Number(n).toLocaleString('zh-CN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function showToast(html) {
    toast.innerHTML = html;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 3200);
  }

  function recalc() {
    var subtotal = 0;

    priceInputs.forEach(function (input) {
      var qty = Number(input.getAttribute('data-qty')) || 0;
      var price = parseFloat(input.value);
      if (isNaN(price) || price < 0) price = 0;

      var lineTotal = qty * price;
      subtotal += lineTotal;

      var cell = document.querySelector('[data-line-total="' + input.getAttribute('data-line') + '"]');
      if (cell) cell.textContent = money(lineTotal);
    });

    var tax = subtotal * 0.13;

    document.querySelector('[data-subtotal]').textContent = money(subtotal);
    document.querySelector('[data-tax]').textContent = money(tax);
    document.querySelector('[data-total]').textContent = money(subtotal + tax);
    if (modalTotal) modalTotal.textContent = money(subtotal + tax);
  }

  function setView(view) {
    currentView = view;
    app.setAttribute('data-view', view);

    document.querySelectorAll('[data-view-btn]').forEach(function (btn) {
      var active = btn.getAttribute('data-view-btn') === view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    var editable = view !== 'sent';
    priceInputs.forEach(function (input) { input.disabled = !editable; });
    if (reasonInput) reasonInput.disabled = !editable;

    if (shareBtn) {
      var canShare = view === 'sent';
      shareBtn.disabled = !canShare;
      shareBtn.title = canShare ? '生成只读分享链接' : '确认价格后可生成分享链接';
    }
  }

  function openConfirm() {
    if (currentView !== 'draft') return;
    if (reasonInput && !reasonInput.value.trim()) {
      showToast('请先填写改价理由');
      reasonInput.focus();
      return;
    }
    recalc();
    overlay.hidden = false;
    document.querySelector('[data-role="do-confirm"]').focus();
  }

  function closeConfirm() {
    overlay.hidden = true;
    var trigger = document.querySelector('[data-role="confirm"]');
    if (trigger) trigger.focus();
  }

  document.querySelectorAll('[data-view-btn]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      setView(btn.getAttribute('data-view-btn'));
    });
  });

  priceInputs.forEach(function (input) {
    input.addEventListener('input', function () {
      input.value = input.value.replace(/[^\d.]/g, '');
    });
    input.addEventListener('blur', function () {
      var price = parseFloat(input.value);
      input.value = (isNaN(price) ? 0 : price).toFixed(2);
      recalc();
    });
  });

  var saveBtn = document.querySelector('[data-role="save"]');
  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      if (!reasonInput || !reasonInput.value.trim()) {
        showToast('请先填写改价理由');
        if (reasonInput) reasonInput.focus();
        return;
      }
      recalc();
      var total = document.querySelector('[data-total]').textContent;
      showToast('改价已保存 <span class="mono">含税 ' + total + ' · 待有权人确认</span>');
    });
  }

  var confirmBtn = document.querySelector('[data-role="confirm"]');
  if (confirmBtn) confirmBtn.addEventListener('click', openConfirm);

  var cancelBtn = document.querySelector('[data-role="cancel-confirm"]');
  if (cancelBtn) cancelBtn.addEventListener('click', closeConfirm);

  var doConfirmBtn = document.querySelector('[data-role="do-confirm"]');
  if (doConfirmBtn) {
    doConfirmBtn.addEventListener('click', function () {
      recalc();
      closeConfirm();
      setView('sent');
      showToast('已确认价格 <span class="mono">确认版本 v3 · 当前版本 v4</span>');
    });
  }

  overlay.addEventListener('click', function (event) {
    if (event.target === overlay) closeConfirm();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !overlay.hidden) closeConfirm();
  });

  var copyBtn = document.querySelector('[data-role="copy"]');
  if (copyBtn) {
    copyBtn.addEventListener('click', function () {
      var text = '【织序报价】苏州云锦服饰有限公司 · BJ251203-0001 · v3 · 含税合计 ' +
        document.querySelector('[data-total]').textContent;

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(function () {});
      }
      showToast('报价已复制 <span class="mono">BJ251203-0001 · v3</span>');
    });
  }

  if (shareBtn) {
    shareBtn.addEventListener('click', function () {
      if (shareBtn.disabled) return;
      var link = 'https://quote.zhixu.app/q/BJ251203-0001?v=3';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).catch(function () {});
      }
      showToast('分享链接已生成 <span class="mono">' + link + '</span>');
    });
  }

  recalc();
  setView('draft');
})();
