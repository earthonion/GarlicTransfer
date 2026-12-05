(() => {
  const assistant = document.getElementById('saveAssistantPanel');
  const answer = document.getElementById('saveAssistantAnswer');
  const question = document.getElementById('saveAssistantQuestion');
  const inventory = document.getElementById('wildsInventoryPanel');
  const search = document.getElementById('wildsInventorySearch');
  const table = document.getElementById('wildsInventoryRows');
  const status = document.getElementById('wildsInventoryStatus');
  let selected, pendingQuestion, pendingInventory, rows;

  document.getElementById('saveAssistantForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || pendingQuestion || !question.value.trim()) return;
    const request = pendingQuestion = {};
    answer.textContent = 'Waiting for Ollama…';
    try {
      const result = await window.saveEditor.askAssistant({ ...selected, question: question.value });
      if (pendingQuestion === request) answer.textContent = result;
    } catch (error) {
      if (pendingQuestion === request) answer.textContent = error.message;
    } finally {
      if (pendingQuestion === request) pendingQuestion = null;
    }
  });

  function renderRows() {
    if (!rows) return;
    const query = search.value.trim().toLowerCase();
    const visible = rows.filter(row => row.item.toLowerCase().includes(query) ||
      row.location.toLowerCase().includes(query) || String(row.id) === query);
    const fragment = document.createDocumentFragment();
    for (const row of visible) {
      const tr = document.createElement('tr');
      for (const value of [row.item, row.amount, row.location, row.hunter, row.slot, row.id]) {
        const cell = document.createElement('td');
        cell.textContent = value;
        tr.append(cell);
      }
      fragment.append(tr);
    }
    table.replaceChildren(fragment);
    status.textContent = `${visible.length} of ${rows.length} item stacks`;
  }

  search.addEventListener('input', renderRows);
  inventory.addEventListener('toggle', async () => {
    if (!inventory.open || !selected || rows || pendingInventory) return;
    const request = pendingInventory = {};
    status.textContent = 'Reading inventory…';
    try {
      const result = await window.saveEditor.wildsInventory(selected);
      if (pendingInventory !== request) return;
      rows = result.sort((a, b) => a.item.localeCompare(b.item));
      renderRows();
    } catch (error) {
      if (pendingInventory === request) status.textContent = error.message;
    } finally {
      if (pendingInventory === request) pendingInventory = null;
    }
  });

  window.SaveInspector = {
    setFile(file) {
      if (file && selected?.root === file.root && selected?.path === file.path) return;
      selected = file;
      pendingQuestion = pendingInventory = rows = null;
      assistant.open = inventory.open = false;
      inventory.hidden = !file || !/(^|[\\/])data001slot\.bin$/i.test(file.path);
      answer.textContent = status.textContent = question.value = search.value = '';
      table.replaceChildren();
    },
  };
})();
