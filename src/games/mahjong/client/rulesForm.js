'use strict';

(() => {
  const lengths = [['single', '一局'], ['east', '东风'], ['south', '半庄']];
  const defaults = {
    ai: 3, clock: 'standard', red: true, open: true, length: 'east',
    startPoints: 25000, targetPoints: 30000, bust: true,
  };
  const createNode = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function create(parent, config = {}, { compact = false, disabled = false, clocks, showAI = true } = {}) {
    const initial = { ...defaults, ...config };
    const presetEntries = Object.entries(clocks || { standard: { label: '5 秒 + 20 秒' } });
    const panel = createNode('fieldset', '', 'mj-rule-form' + (compact ? ' is-compact' : ''));
    panel.append(createNode('legend', '四人麻将规则'));

    const primary = createNode('div', '', 'mj-rule-fields');
    const segment = createNode('fieldset', '', 'mj-rule-length');
    segment.append(createNode('legend', '对局长度'));
    let length = lengths.some(([id]) => id === initial.length) ? initial.length : defaults.length;
    const buttons = lengths.map(([id, label]) => {
      const button = createNode('button', label);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(id === length));
      button.addEventListener('click', () => {
        length = id;
        for (const [value, choice] of buttons) choice.setAttribute('aria-pressed', String(value === length));
      });
      segment.append(button);
      return [id, button];
    });
    primary.append(segment);

    function field(row, name, control) {
      const label = createNode('label', '', 'mj-rule-field');
      label.append(createNode('span', name), control);
      row.append(label);
      return control;
    }
    function select(entries, value) {
      const control = document.createElement('select');
      for (const [id, label] of entries) control.add(new Option(label, id));
      control.value = String(value);
      if (control.selectedIndex < 0) control.selectedIndex = 0;
      return control;
    }

    const clock = field(primary, '思考时间', select(presetEntries.map(([id, preset]) => [id, preset.label]), initial.clock));
    if (!compact) clock.id = 'mj-clock-setting';
    const ai = showAI ? field(primary, '电脑席位', select([[0, '不补位'], [1, '最多 1 名'], [2, '最多 2 名'], [3, '最多 3 名']], initial.ai)) : null;

    const advanced = document.createElement('details');
    advanced.append(createNode('summary', '高级规则'));
    const points = createNode('div', '', 'mj-rule-fields');
    function pointInput(value) {
      const control = document.createElement('input');
      control.type = 'number';
      control.min = '100';
      control.max = '200000';
      control.step = '100';
      control.value = String(value);
      return control;
    }
    const start = field(points, '起始点数', pointInput(initial.startPoints));
    const target = field(points, '目标点数', pointInput(initial.targetPoints));
    const toggles = createNode('div', '', 'mj-rule-toggles');
    function toggle(name, checked, explanation) {
      const label = createNode('label');
      const control = document.createElement('input');
      control.type = 'checkbox';
      control.checked = checked;
      label.append(control, createNode('span', name));
      label.title = explanation;
      toggles.append(label);
      return control;
    }
    const bust = toggle('负分结束', initial.bust, '有玩家点数低于零时结束对局');
    const red = toggle('赤宝牌', initial.red, '万、筒、索各一张赤五');
    const open = toggle('食断', initial.open, '允许副露后以断幺九和牌');

    const error = createNode('p', '', 'mj-rule-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    advanced.append(points, toggles, error);
    advanced.open = ['startPoints', 'targetPoints', 'bust', 'red', 'open'].some(key => initial[key] !== defaults[key]);
    panel.append(primary, advanced);
    panel.disabled = disabled;
    parent.replaceChildren(panel);

    function clearError() {
      start.removeAttribute('aria-invalid');
      target.removeAttribute('aria-invalid');
      error.textContent = '';
      error.hidden = true;
    }
    panel.addEventListener('input', clearError);
    function invalid(control, message) {
      advanced.open = true;
      control.setAttribute('aria-invalid', 'true');
      error.hidden = false;
      error.textContent = message;
      control.focus();
      return null;
    }
    const validPoints = number => Number.isInteger(number) && number >= 100 && number <= 200000 && number % 100 === 0;
    const editor = {
      read() {
        clearError();
        const startPoints = start.valueAsNumber;
        const targetPoints = target.valueAsNumber;
        if (!validPoints(startPoints)) return invalid(start, '起始点数须为 100 至 200,000 间的整百数。');
        if (!validPoints(targetPoints)) return invalid(target, '目标点数须为 100 至 200,000 间的整百数。');
        if (targetPoints < startPoints) return invalid(target, '目标点数须大于或等于起始点数。');
        return { ai: ai ? Number(ai.value) : initial.ai, clock: clock.value, red: red.checked,
          open: open.checked, length, startPoints, targetPoints, bust: bust.checked };
      },
      setDisabled(value) { panel.disabled = Boolean(value); },
    };
    // Open the advanced section when an enclosing lobby form rejects this input.
    panel.addEventListener('invalid', event => {
      event.preventDefault();
      editor.read();
    }, true);
    return editor;
  }

  window.MahjongRules = { create };
})();
