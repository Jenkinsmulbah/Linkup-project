function isAtLeast18(dateString, today = new Date()) {
  if (typeof dateString !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(dateString)) return false;
  const birth = new Date(`${dateString}T00:00:00.000Z`);
  if (Number.isNaN(birth.getTime()) || birth.toISOString().slice(0, 10) !== dateString) return false;
  const cutoff = new Date(Date.UTC(today.getUTCFullYear() - 18, today.getUTCMonth(), today.getUTCDate()));
  return birth <= cutoff;
}

module.exports = { isAtLeast18 };
