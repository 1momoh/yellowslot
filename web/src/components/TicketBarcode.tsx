"use client";

function hexToBytes(hex: string): number[] {
  const clean = hex.replace(/^0x/i, "").replace(/[^0-9a-f]/gi, "");
  const padded = clean.padEnd(64, "a5");
  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 2) {
    bytes.push(parseInt(padded.slice(i, i + 2), 16));
  }
  return bytes;
}

/**
 * Deterministic decorative barcode or QR-like bit matrix generated from a hex hash.
 * Purely decorative (aria-hidden="true").
 */
export function TicketBarcode({
  hash,
  variant = "bars",
  label,
  width = 144,
  height = 36,
}: {
  hash: string;
  variant?: "bars" | "matrix";
  label?: string;
  width?: number;
  height?: number;
}) {
  const bytes = hexToBytes(hash);

  if (variant === "matrix") {
    const size = 9;
    const cells: Array<{ x: number; y: number }> = [];
    let bitIdx = 0;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        // Decorative 3x3 finder corners at top-left, top-right, bottom-left
        const inTL = x < 3 && y < 3;
        const inTR = x >= size - 3 && y < 3;
        const inBL = x < 3 && y >= size - 3;

        if (inTL || inTR || inBL) {
          const lx = inTR ? x - (size - 3) : x;
          const ly = inBL ? y - (size - 3) : y;
          const isBorder = lx === 0 || lx === 2 || ly === 0 || ly === 2;
          const isCenter = lx === 1 && ly === 1;
          if (isBorder || isCenter) {
            cells.push({ x, y });
          }
          continue;
        }

        const b = bytes[Math.floor(bitIdx / 8) % bytes.length];
        const bit = (b >> (bitIdx % 8)) & 1;
        bitIdx++;
        if (bit === 1) {
          cells.push({ x, y });
        }
      }
    }

    const boxSize = width;
    return (
      <div className="ticket-matrix-wrap" aria-hidden="true">
        <svg
          width={boxSize}
          height={boxSize}
          viewBox={`0 0 ${size} ${size}`}
          shapeRendering="crispEdges"
          className="ticket-matrix-svg"
        >
          {cells.map((c) => (
            <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width={0.88} height={0.88} fill="currentColor" />
          ))}
        </svg>
        {label && <span className="ticket-barcode-label mono">{label}</span>}
      </div>
    );
  }

  // Linear barcode derived from hash nibbles
  const bars: Array<{ x: number; w: number }> = [];
  let cursor = 0;
  const totalUnits = 96;
  let i = 0;

  // Guard bars
  bars.push({ x: 0, w: 1.5 });
  cursor = 3;

  while (cursor < totalUnits - 4) {
    const byte = bytes[i % bytes.length];
    const nibble = i % 2 === 0 ? (byte >> 4) & 0xf : byte & 0xf;
    const barW = nibble % 4 === 0 ? 3 : nibble % 2 === 0 ? 2 : 1;
    const gapW = ((nibble >> 2) % 3) + 1;
    if (cursor + barW <= totalUnits - 3) {
      bars.push({ x: cursor, w: barW });
    }
    cursor += barW + gapW;
    i++;
  }

  bars.push({ x: totalUnits - 1.5, w: 1.5 });

  return (
    <div className="ticket-barcode-wrap" aria-hidden="true">
      <svg
        width="100%"
        height={height}
        viewBox={`0 0 ${totalUnits} ${height}`}
        preserveAspectRatio="none"
        className="ticket-barcode-svg"
        style={{ maxWidth: width }}
      >
        {bars.map((b, idx) => (
          <rect key={idx} x={b.x} y={0} width={b.w} height={height} fill="currentColor" />
        ))}
      </svg>
      {label && <span className="ticket-barcode-label mono">{label}</span>}
    </div>
  );
}
