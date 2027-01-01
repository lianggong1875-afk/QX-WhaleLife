/** 日记模式下的输入上下文预算、触发/目标阈值与可截断前缀计算纯函数；不负责落盘提交，日记边界与配额扣减仍归原生写入器所有。 */
// The host already persists each conversation's budget and compression ratios.
// In legacy mode budget_tokens is a history limit, not this opt-in input budget.
export function dailyBudget(policy, available) {
  if (!policy?.history_enabled || policy.memory_mode !== 'diary' ||
    ![32768, 65536].includes(policy.budget_tokens))return null;
  const input = Number.isFinite(available) ? Math.min(available, policy.budget_tokens) : null;
  return {requested: policy.budget_tokens, input,
    trigger: input && Math.ceil(input*policy.compression_trigger_percent/100),
    target: input && Math.floor(input*policy.compression_target_percent/100)};
}

// Keep recent exchanges when there is room. The native writer is still the only
// owner of diary boundaries, per-day reservation, source checks and commit.
export function dailyPrefix({budget, rows, measured, fixed, outputTokens, prefix, cost, remainingCost}) {
  if (!budget.input || measured<budget.trigger || fixed >= budget.trigger)return [];
  const cut = prefix(rows, measured-budget.target+outputTokens, cost);
  let retained = 0;
  for (let i = rows.length-1; i >= 0; i--) {
    if (rows[i].role !== 'assistant' || ![20, 40].includes(++retained))continue;
    while (i>0 && rows[i].role !== 'user')i--;
    if (i === 0)break;
    if (retained === 40)return cut.length<i ? rows.slice(0, i) : cut;
    if (cut.length>i && remainingCost(rows.slice(i))+outputTokens<budget.trigger)return rows.slice(0, i);
  }
  return cut;
}

export function dailyAllowance({daily, settings}, limit) {
  const used = daily?.day === new Date().toISOString().slice(0, 10) ? (daily.diary ?? 0) : 0;
  return Math.max(0, Math.min(limit, (settings.daily_memory_tokens ?? 20000)-used));
}
