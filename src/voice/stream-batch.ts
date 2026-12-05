// The stream endpoint accepts up to 64 KiB. Only combine chunks already waiting.
export function takeStreamBatch(queue: ArrayBuffer[]): ArrayBuffer {
  const first = queue.shift()!;
  let bytes = first.byteLength;
  let count = 0;
  while (count < queue.length && bytes + queue[count].byteLength <= 65536) {
    bytes += queue[count++].byteLength;
  }
  if (!count) return first;
  const output = new Uint8Array(bytes);
  output.set(new Uint8Array(first));
  let offset = first.byteLength;
  for (const chunk of queue.splice(0, count)) {
    output.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }
  return output.buffer;
}
