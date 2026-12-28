import { useEffect, useState } from 'react';

/** The way from a computer to the better camera: a code that opens the scanner on the phone that is pointed at it. */
export function OnPhone() {
  const [code, setCode] = useState<{ size: number; path: string } | null>(null);
  useEffect(() => {
    let gone = false;
    import('uqr').then(
      ({ encode }) => {
        const { size, data } = encode(`${location.origin}/#scan`, { border: 2 });
        const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
        if (!gone) setCode({ size, path });
      },
      () => {}, // The address is there to type.
    );
    return () => {
      gone = true;
    };
  }, []);
  return (
    <div className="on-phone">
      {/* Light in the dark theme too: cameras look for dark on light. */}
      <div className="on-phone__code" data-theme="light" aria-hidden="true">
        {code && (
          <svg viewBox={`0 0 ${code.size} ${code.size}`} shapeRendering="crispEdges">
            <path d={code.path} fill="currentColor" />
          </svg>
        )}
      </div>
      <div>
        <h3>Scan with your phone</h3>
        <p className="ds-muted">Point its camera at this code, or open {location.host} on it. The PDF is made on the phone, ready to share from there.</p>
      </div>
    </div>
  );
}
