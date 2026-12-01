import {
  getState,
  hydrateFinanceState,
  isFinanceCloudReady,
  setFinanceCloudReady,
  subscribe,
  uid,
  dateKey,
  money,
  update,
} from '../../js/storage.js';
import { icon, escapeHTML, toast, modal, closeModal, emptyState } from '../../js/ui.js';
import { observeToolHeight } from '../../dock-utils.js';

const ACCOUNTS = ['Bank', 'Cash', 'Savings'];
const CATEGORIES = ['Food', 'Transport', 'Shopping', 'Home', 'Salary', 'Other'];
const MAX_AMOUNT = 1000000000;
const MAX_TRANSACTIONS = 50000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const root = document.getElementById('expense-tool');
let month = dateKey().slice(0, 7);
let balancesVisible = false;
let filters = { search: '', type: 'all', category: 'all', account: 'all' };
let firebaseSyncStatus = 'local';

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, mon, day] = value.split('-').map(Number);
  const date = new Date(year, mon - 1, day, 12);
  return (
    year >= 1900 &&
    year <= 9999 &&
    date.getFullYear() === year &&
    date.getMonth() === mon - 1 &&
    date.getDate() === day
  );
}

function isMonth(value) {
  return typeof value === 'string' && /^(19\d{2}|[2-9]\d{3})-(0[1-9]|1[0-2])$/.test(value);
}
function monthLabel(value) {
  return new Date(`${value}-01T12:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });
}
function prettyDate(value) {
  return new Date(`${value}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}
function safeText(value) {
  return escapeHTML(value);
}
function amountValid(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_AMOUNT;
}

export function validateExpenseBackup(data) {
  const fail = (message) => {
    throw new Error(`${message} Nothing has been replaced.`);
  };
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    data.version !== 1 ||
    data.kind !== 'mydock-expenses'
  )
    fail('Choose a My Dock expense backup (version 1).');
  if (!Array.isArray(data.transactions) || data.transactions.length > MAX_TRANSACTIONS)
    fail('The backup transaction list is missing or too large.');
  if (!Array.isArray(data.accounts) || data.accounts.length !== ACCOUNTS.length)
    fail('The backup must include Bank, Cash, and Savings opening balances.');
  const ids = new Set();
  const transactions = data.transactions.map((item, index) => {
    const row = index + 1;
    if (!item || typeof item !== 'object' || Array.isArray(item))
      fail(`Transaction ${row} is invalid.`);
    if (typeof item.id !== 'string' || !item.id.trim() || item.id.length > 128 || ids.has(item.id))
      fail(`Transaction ${row} has an invalid or duplicate ID.`);
    if (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 120)
      fail(`Transaction ${row} needs a description of 1–120 characters.`);
    if (!['income', 'expense'].includes(item.type) || !amountValid(item.amount))
      fail(
        `Transaction ${row} needs a valid type and a positive whole-yen amount up to ${MAX_AMOUNT.toLocaleString('en-US')}.`,
      );
    if (
      !CATEGORIES.includes(item.category) ||
      !ACCOUNTS.includes(item.account) ||
      !isDate(item.date)
    )
      fail(`Transaction ${row} has an invalid category, account, or date.`);
    ids.add(item.id);
    return {
      id: item.id,
      title: item.title.trim(),
      type: item.type,
      amount: item.amount,
      category: item.category,
      account: item.account,
      date: item.date,
    };
  });
  const names = new Set();
  const accounts = data.accounts.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !ACCOUNTS.includes(item.name) ||
      names.has(item.name) ||
      !Number.isSafeInteger(item.openingBalance) ||
      Math.abs(item.openingBalance) > 1000000000000
    )
      fail('Each account needs a unique name and a valid whole-yen opening balance.');
    names.add(item.name);
    return { name: item.name, openingBalance: item.openingBalance };
  });
  return { version: 1, kind: 'mydock-expenses', transactions, accounts };
}

function showError(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function isExpenseEditingReady() {
  return navigator.onLine && isFinanceCloudReady();
}

function save(mutator, message, errorElement) {
  if (!isExpenseEditingReady()) {
    const text = navigator.onLine
      ? 'Connect to Firebase and wait for sync before changing expense data.'
      : 'Reconnect to the internet and wait for Firebase sync before changing expense data.';
    if (errorElement) showError(errorElement, text);
    else toast(text);
    return false;
  }
  try {
    update(mutator);
    if (errorElement) showError(errorElement, '');
    if (message) toast(message);
    return true;
  } catch (error) {
    const text = error?.message || 'Could not save your changes. Please try again.';
    if (errorElement) showError(errorElement, text);
    else toast(text);
    return false;
  }
}

function renderAccounts(state = getState()) {
  if (!root) return;
  const balances = Object.fromEntries(
    ACCOUNTS.map((name) => [
      name,
      Number(state.accounts?.find((account) => account.name === name)?.openingBalance) || 0,
    ]),
  );
  for (const transaction of state.transactions) {
    if (ACCOUNTS.includes(transaction.account))
      balances[transaction.account] +=
        transaction.type === 'income' ? transaction.amount : -transaction.amount;
  }
  root.querySelector('#expense-accounts').innerHTML = ACCOUNTS.map(
    (name) =>
      `<div><div class="tool-account-name">${name}</div><div class="tool-account-value">${balancesVisible ? safeText(money(balances[name])) : '<span aria-label="Balance hidden">••••••</span>'}</div></div>`,
  ).join('');
  const toggle = root.querySelector('#balance-toggle');
  toggle.innerHTML = `${icon(balancesVisible ? 'lock' : 'eye', 16)} ${balancesVisible ? 'Hide balances' : 'Show balances'}`;
  toggle.setAttribute('aria-pressed', String(balancesVisible));
}

function lockBalances() {
  if (balancesVisible) {
    balancesVisible = false;
    renderAccounts();
  }
  // An opening-balance editor also contains private financial information.
  if (document.getElementById('accounts-form')) closeModal();
}

function renderTransactions(state = getState()) {
  const monthRows = state.transactions.filter((transaction) => transaction.date.startsWith(month));
  const query = filters.search.toLocaleLowerCase();
  const rows = monthRows
    .filter(
      (transaction) =>
        (!query || transaction.title.toLocaleLowerCase().includes(query)) &&
        (filters.type === 'all' || transaction.type === filters.type) &&
        (filters.category === 'all' || transaction.category === filters.category) &&
        (filters.account === 'all' || transaction.account === filters.account),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const target = root.querySelector('#expense-transactions');
  root.querySelector('#expense-count').textContent =
    `${rows.length} of ${monthRows.length} ${monthRows.length === 1 ? 'transaction' : 'transactions'}`;
  const active = Boolean(
    filters.search ||
      filters.type !== 'all' ||
      filters.category !== 'all' ||
      filters.account !== 'all',
  );
  root.querySelector('#expense-clear-filters').hidden = !active;
  if (!rows.length) {
    target.innerHTML = emptyState(
      'wallet',
      active ? 'No matching transactions' : 'A fresh page for this month',
      active
        ? 'Try another search or clear the filters.'
        : 'Add an income or expense to start your monthly overview.',
    );
    root.querySelector('#expense-filter-total').innerHTML = '';
    return;
  }
  target.innerHTML = `<div class="table-wrap"><table class="tool-table"><caption class="tool-sr-only">${safeText(monthLabel(month))} transactions</caption><thead><tr><th scope="col">Description</th><th scope="col">Date</th><th scope="col">Account</th><th scope="col" class="tool-amount">Amount</th><th scope="col"><span class="tool-sr-only">Actions</span></th></tr></thead><tbody>${rows.map((transaction) => `<tr><td class="tool-title-cell"><strong>${safeText(transaction.title)}</strong><small>${safeText(transaction.category)} · ${transaction.type === 'income' ? 'Income' : 'Expense'}</small></td><td class="tool-date"><time datetime="${safeText(transaction.date)}">${safeText(prettyDate(transaction.date))}</time></td><td><span class="badge">${safeText(transaction.account)}</span></td><td class="tool-amount ${transaction.type === 'income' ? 'income' : 'expense'}">${transaction.type === 'income' ? '+' : '−'}${safeText(money(transaction.amount))}</td><td><button type="button" class="icon-btn" data-delete-transaction="${safeText(transaction.id)}" aria-label="Delete ${safeText(transaction.title)}">${icon('trash', 16)}</button></td></tr>`).join('')}</tbody></table></div>`;
  const income = rows
    .filter((row) => row.type === 'income')
    .reduce((sum, row) => sum + row.amount, 0);
  const expense = rows
    .filter((row) => row.type === 'expense')
    .reduce((sum, row) => sum + row.amount, 0);
  root.querySelector('#expense-filter-total').innerHTML =
    `<span>${active ? 'Filtered' : 'Listed'} income <strong>${safeText(money(income))}</strong></span><span>Expenses <strong>${safeText(money(expense))}</strong></span><span>Net <strong>${safeText(money(income - expense))}</strong></span>`;
  target.querySelectorAll('[data-delete-transaction]').forEach(
    (button) => (button.disabled = !isExpenseEditingReady()),
  );
}

function render(state = getState()) {
  if (!root) return;
  const cloudReady = isExpenseEditingReady();
  const cloudStatus = root.querySelector('#expense-cloud-status');
  cloudStatus.hidden = cloudReady;
  if (!navigator.onLine) {
    cloudStatus.textContent =
      'You are offline. Expense editing is locked until the internet and Firebase sync are restored.';
  } else if (firebaseSyncStatus === 'error') {
    cloudStatus.textContent =
      'Firebase sync is unavailable. Editing is disabled; any existing device copy is retained until sync is confirmed.';
  } else if (firebaseSyncStatus === 'connecting' || firebaseSyncStatus === 'syncing') {
    cloudStatus.textContent =
      'Connecting to your Firebase workspace. Editing is locked until sync is confirmed; existing device data is retained during migration.';
  } else if (firebaseSyncStatus === 'synced') {
    cloudStatus.textContent =
      'Firebase is synced, but this browser could not clear its temporary finance cache. Editing remains locked.';
  } else {
    cloudStatus.textContent =
      'Sign in to Firebase to load and change expenses. Editing is locked; any existing device data is retained until Firebase confirms migration.';
  }
  root.querySelectorAll('#transaction-form input, #transaction-form select, #transaction-form button').forEach(
    (element) => (element.disabled = !cloudReady),
  );
  root.querySelector('#edit-accounts').disabled = !cloudReady;
  root.querySelector('#export-expenses').disabled = !cloudReady || firebaseSyncStatus !== 'synced';
  root.querySelector('#import-expenses').disabled = !cloudReady;
  root.querySelector('#expense-file').disabled = !cloudReady;
  root.querySelector('#expense-demo').hidden = !state.demo;
  const rows = state.transactions.filter((transaction) => transaction.date.startsWith(month));
  const income = rows
    .filter((transaction) => transaction.type === 'income')
    .reduce((sum, transaction) => sum + transaction.amount, 0);
  const expense = rows
    .filter((transaction) => transaction.type === 'expense')
    .reduce((sum, transaction) => sum + transaction.amount, 0);
  root.querySelector('#expense-month-caption').textContent =
    `${monthLabel(month)} · totals include all categories and accounts`;
  root.querySelector('#expense-summary').innerHTML =
    `<article class="metric income"><div class="tool-metric-label">${icon('download', 16)} Monthly income</div><div class="metric-number">${safeText(money(income))}</div><p>Money coming in</p></article><article class="metric expense"><div class="tool-metric-label">${icon('upload', 16)} Monthly expenses</div><div class="metric-number">${safeText(money(expense))}</div><p>Money going out</p></article><article class="metric net"><div class="tool-metric-label">${icon('wallet', 16)} Monthly net</div><div class="metric-number">${safeText(money(income - expense))}</div><p>Income minus expenses · not account balance</p></article>`;
  root.querySelector('#expense-prev').disabled = month === '1900-01';
  root.querySelector('#expense-next').disabled = month === '9999-12';
  renderAccounts(state);
  renderTransactions(state);
}

function setMonth(value) {
  if (!isMonth(value)) {
    root.querySelector('#expense-month').value = month;
    toast('Choose a valid month between 1900 and 9999.');
    return;
  }
  month = value;
  root.querySelector('#expense-month').value = month;
  render();
}

function moveMonth(direction) {
  const [year, mon] = month.split('-').map(Number);
  const next = new Date(year, mon - 1 + direction, 1, 12);
  const value = dateKey(next).slice(0, 7);
  if (isMonth(value)) setMonth(value);
}

function deleteTransaction(id) {
  const transaction = getState().transactions.find((row) => row.id === id);
  if (!transaction) return;
  const content = modal(
    'Delete this transaction?',
    `<p>Remove <strong>${safeText(transaction.title)}</strong> (${safeText(money(transaction.amount))}) from ${safeText(transaction.account)}? Your account balance and monthly totals will update.</p><p class="muted tool-small">This cannot be undone without a backup.</p><div class="tool-dialog-actions"><button type="button" class="btn" data-cancel>Keep transaction</button><button type="button" class="btn danger" data-confirm>Delete transaction</button></div>`,
  );
  content.querySelector('[data-cancel]').onclick = closeModal;
  content.querySelector('[data-confirm]').onclick = () => {
    if (
      save((state) => {
        state.transactions = state.transactions.filter((row) => row.id !== id);
      }, 'Transaction deleted.')
    )
      closeModal();
  };
}

function editAccounts() {
  const state = getState();
  const content = modal(
    'Opening balances',
    `<p class="muted tool-small">Set the balance before your first recorded transaction for each account. Negative balances are allowed. These balances are stored in Firebase and are not connected to a bank.</p><form id="accounts-form" class="form-grid" novalidate>${ACCOUNTS.map((name) => `<label class="field full">${name} opening balance (JPY)<input type="number" name="${name}" step="1" min="-1000000000000" max="1000000000000" required inputmode="decimal" value="${safeText(state.accounts?.find((account) => account.name === name)?.openingBalance || 0)}"></label>`).join('')}<p id="account-error" class="tool-form-error full" role="alert" hidden></p><div class="tool-dialog-actions full"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">Save balances</button></div></form>`,
  );
  content.querySelector('[data-cancel]').onclick = closeModal;
  content.querySelector('form').onsubmit = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const accounts = ACCOUNTS.map((name) => ({
      name,
      openingBalance: Number(form.elements.namedItem(name).value),
    }));
    const valid = accounts.every(
      (account) =>
        form.elements.namedItem(account.name).value.trim() !== '' &&
        Number.isSafeInteger(account.openingBalance) &&
        Math.abs(account.openingBalance) <= 1000000000000,
    );
    if (!valid) {
      showError(
        content.querySelector('#account-error'),
        'Enter a whole-yen opening balance for every account, between −1 trillion and 1 trillion JPY.',
      );
      return;
    }
    if (
      save(
        (current) => {
          current.accounts = accounts;
        },
        'Opening balances updated.',
        content.querySelector('#account-error'),
      )
    )
      closeModal();
  };
}

function exportExpenses() {
  if (!isExpenseEditingReady() || firebaseSyncStatus !== 'synced') {
    toast('Wait for Firebase to finish syncing before exporting expense data.');
    return;
  }
  try {
    const state = getState();
    const backup = {
      kind: 'mydock-expenses',
      version: 1,
      exportedAt: new Date().toISOString(),
      accounts: state.accounts,
      transactions: state.transactions,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `mydock-expenses-${dateKey()}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('Expense backup downloaded. Keep it private.');
  } catch (error) {
    toast(error?.message || 'Could not export the expense backup.');
  }
}

async function importExpenses(file) {
  if (!file) return;
  try {
    if (!file.size || file.size > MAX_FILE_BYTES)
      throw new Error('Choose a nonempty JSON backup smaller than 20 MB.');
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error('This file is not valid JSON. Nothing has been replaced.');
    }
    const backup = validateExpenseBackup(data);
    const current = getState();
    const content = modal(
      'Replace all expense data?',
      `<p>You selected <strong>${safeText(file.name)}</strong>.</p><div class="tool-confirm-box">This will replace <strong>${current.transactions.length.toLocaleString('en-US')} current transactions</strong> with <strong>${backup.transactions.length.toLocaleString('en-US')} imported transactions</strong>, across every month, and replace all three opening balances.</div><p class="muted tool-small">Tasks, work shifts, files, and your profile will not change. Export a backup first if you need to keep your current expenses. This action cannot be undone.</p><label class="row tool-small"><input type="checkbox" id="confirm-expense-replacement"> I understand that all expense data will be replaced.</label><p class="tool-form-error" id="import-error" role="alert" hidden></p><div class="tool-dialog-actions"><button type="button" class="btn" data-cancel>Cancel import</button><button type="button" class="btn danger" data-confirm disabled>Replace expense data</button></div>`,
    );
    content.querySelector('[data-cancel]').onclick = closeModal;
    const confirm = content.querySelector('[data-confirm]');
    content.querySelector('#confirm-expense-replacement').onchange = (event) => {
      confirm.disabled = !event.target.checked;
    };
    confirm.onclick = () => {
      if (!content.querySelector('#confirm-expense-replacement').checked) return;
      confirm.disabled = true;
      balancesVisible = false;
      const saved = save(
        (state) => {
          state.transactions = backup.transactions.map((transaction) => ({ ...transaction }));
          state.accounts = backup.accounts.map((account) => ({ ...account }));
        },
        'Expense backup imported. Other My Dock data was kept.',
        content.querySelector('#import-error'),
      );
      if (saved) closeModal();
      else confirm.disabled = false;
    };
  } catch (error) {
    toast(error?.message || 'Could not read the backup. Nothing has been replaced.');
  }
}

function init() {
  root.querySelectorAll('[data-icon]').forEach((element) => {
    element.innerHTML = icon(element.dataset.icon, 17);
  });
  root.querySelector('#expense-month').value = month;
  const form = root.querySelector('#transaction-form');
  form.elements.namedItem('date').value = dateKey();
  form.onsubmit = (event) => {
    event.preventDefault();
    const values = new FormData(form);
    const transaction = {
      id: uid(),
      title: String(values.get('title') || '').trim(),
      type: values.get('type'),
      amount: Number(values.get('amount')),
      category: values.get('category'),
      account: values.get('account'),
      date: values.get('date'),
    };
    const error = root.querySelector('#transaction-error');
    if (!transaction.title || transaction.title.length > 120) {
      showError(error, 'Add a description of 1–120 characters.');
      form.elements.namedItem('title').focus();
      return;
    }
    if (!amountValid(transaction.amount)) {
      showError(error, 'Enter a positive whole-yen amount, up to 1,000,000,000 JPY.');
      form.elements.namedItem('amount').focus();
      return;
    }
    if (
      !isDate(transaction.date) ||
      !['income', 'expense'].includes(transaction.type) ||
      !CATEGORIES.includes(transaction.category) ||
      !ACCOUNTS.includes(transaction.account)
    ) {
      showError(
        error,
        'Check the date, type, category, and account. Dates must be between 1900 and 9999.',
      );
      return;
    }
    if (
      save(
        (state) => {
          if (state.transactions.length >= MAX_TRANSACTIONS)
            throw new Error(
              'This workspace has reached the transaction limit. Export an archive before removing older entries.',
            );
          state.transactions.push(transaction);
        },
        'Transaction added.',
        error,
      )
    ) {
      form.elements.namedItem('title').value = '';
      form.elements.namedItem('amount').value = '';
      if (transaction.date.slice(0, 7) !== month) setMonth(transaction.date.slice(0, 7));
      form.elements.namedItem('title').focus();
    }
  };
  form.elements.namedItem('type').onchange = (event) => {
    const category = form.elements.namedItem('category');
    if (event.target.value === 'income' && category.value === 'Food') category.value = 'Salary';
    else if (event.target.value === 'expense' && category.value === 'Salary')
      category.value = 'Food';
  };
  root.querySelector('#expense-month').onchange = (event) => setMonth(event.target.value);
  root.querySelector('#expense-prev').onclick = () => moveMonth(-1);
  root.querySelector('#expense-next').onclick = () => moveMonth(1);
  root.querySelector('#expense-current').onclick = () => setMonth(dateKey().slice(0, 7));
  root.querySelector('#balance-toggle').onclick = () => {
    balancesVisible = !balancesVisible;
    renderAccounts();
  };
  root.querySelector('#edit-accounts').onclick = editAccounts;
  root.querySelector('#expense-filters').onsubmit = (event) => event.preventDefault();
  root.querySelector('#expense-search').oninput = (event) => {
    filters.search = event.target.value.trim();
    renderTransactions();
  };
  for (const [id, key] of [
    ['expense-type-filter', 'type'],
    ['expense-category-filter', 'category'],
    ['expense-account-filter', 'account'],
  ]) {
    root.querySelector(`#${id}`).onchange = (event) => {
      filters[key] = event.target.value;
      renderTransactions();
    };
  }
  root.querySelector('#expense-clear-filters').onclick = () => {
    filters = { search: '', type: 'all', category: 'all', account: 'all' };
    root.querySelector('#expense-search').value = '';
    ['expense-type-filter', 'expense-category-filter', 'expense-account-filter'].forEach((id) => {
      root.querySelector(`#${id}`).value = 'all';
    });
    renderTransactions();
  };
  root.querySelector('#expense-transactions').onclick = (event) => {
    const button = event.target.closest('[data-delete-transaction]');
    if (button) deleteTransaction(button.dataset.deleteTransaction);
  };
  root.querySelector('#export-expenses').onclick = exportExpenses;
  const fileInput = root.querySelector('#expense-file');
  root.querySelector('#import-expenses').onclick = () => {
    fileInput.value = '';
    fileInput.click();
  };
  fileInput.onchange = (event) => {
    importExpenses(event.target.files?.[0]);
    event.target.value = '';
  };
  window.addEventListener('dock:storage-error', (event) =>
    showError(
      root.querySelector('#tool-storage-error'),
      String(event.detail || 'Browser storage is unavailable. Export a backup before closing.'),
    ),
  );
  window.addEventListener('message', (event) => {
    if (
      event.origin !== location.origin ||
      event.source !== window.parent ||
      event.data?.type !== 'mydock:finance-state'
    )
      return;
    firebaseSyncStatus = String(event.data.status || 'local');
    setFinanceCloudReady(!!event.data.ready);
    try {
      hydrateFinanceState(event.data.transactions, event.data.accounts);
    } catch {
      firebaseSyncStatus = 'error';
      render();
      toast('Firebase expense data could not be validated.');
    }
  });
  window.addEventListener('dock:finance-cloud-status', (event) => {
    if (event.detail?.ready) firebaseSyncStatus = 'synced';
    render();
  });
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  window.addEventListener('blur', lockBalances);
  window.addEventListener('pagehide', lockBalances);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) lockBalances();
  });
  // Also lock when the parent hides the iframe without a document navigation.
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => !entry.isIntersecting)) lockBalances();
      },
      { threshold: 0 },
    );
    observer.observe(root);
  }
  subscribe(render);
  observeToolHeight();
  render();
}

if (root) init();
