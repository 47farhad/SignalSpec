import { cn } from '@/components/ui';

export interface SparklineProps {
  values: number[];
  width?: number;
  height?: number;
  className?: string;
  label: string;
}

/** Minimal SVG polyline sparkline with soft area fill and trailing dot. */
export function Sparkline({ values, width, height = 18, className, label }: SparklineProps) {
  const vbWidth = width ?? 120;
  const vbHeight = Math.max(8, height);
  const padX = 2;
  const padY = 3;
  const plotW = Math.max(1, vbWidth - padX * 2);
  const plotH = Math.max(1, vbHeight - padY * 2);
  const maxVal = values.length > 0 ? Math.max(...values) : 0;
  const isFlatZero = values.length === 0 || maxVal <= 0;

  if (isFlatZero) {
    const midY = vbHeight / 2;
    return (
      <svg
        role="img"
        aria-label={label}
        width={width}
        height={height}
        viewBox={`0 0 ${vbWidth} ${vbHeight}`}
        preserveAspectRatio={width ? 'xMidYMid meet' : 'none'}
        className={cn(width ? 'shrink-0' : 'w-full', 'overflow-visible', className)}
      >
        <line
          x1={padX}
          y1={midY}
          x2={vbWidth - padX}
          y2={midY}
          className="stroke-line-strong"
          strokeWidth={1.25}
          strokeLinecap="round"
        />
      </svg>
    );
  }

  const points = values.map((v, i) => {
    const x = values.length === 1 ? padX + plotW : padX + (i / (values.length - 1)) * plotW;
    const clamped = Math.max(0, v);
    const y = padY + plotH - (clamped / maxVal) * plotH;
    return { x, y };
  });

  const linePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const baseY = (padY + plotH).toFixed(1);
  const firstX = points[0].x.toFixed(1);
  const last = points[points.length - 1];
  const areaPoints = `${firstX},${baseY} ${linePoints} ${last.x.toFixed(1)},${baseY}`;

  return (
    <svg
      role="img"
      aria-label={label}
      width={width}
      height={height}
      viewBox={`0 0 ${vbWidth} ${vbHeight}`}
      preserveAspectRatio={width ? 'xMidYMid meet' : 'none'}
      className={cn(width ? 'shrink-0' : 'w-full', 'overflow-visible', className)}
    >
      <polygon points={areaPoints} className="fill-info-solid/10" />
      <polyline
        points={linePoints}
        fill="none"
        className="stroke-info-solid"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={last.x} cy={last.y} r={2} className="fill-info-solid" />
    </svg>
  );
}
