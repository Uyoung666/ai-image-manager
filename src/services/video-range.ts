const BYTE_RANGE = /^bytes=(\d*)-(\d*)$/;

export function parseVideoRange(header: string, size: number) {
  const match = BYTE_RANGE.exec(header);
  if (!match || size < 1 || !(match[1] || match[2])) {
    return null;
  }
  const first = match[1] ? Number(match[1]) : null;
  const last = match[2] ? Number(match[2]) : null;
  if (
    (first !== null && !Number.isSafeInteger(first)) ||
    (last !== null && !Number.isSafeInteger(last))
  ) {
    return null;
  }
  if (first === null) {
    return last ? { start: Math.max(0, size - last), end: size - 1 } : null;
  }
  const end = Math.min(last ?? size - 1, size - 1);
  return first <= end ? { start: first, end } : null;
}
