// Injects a raw SVG string inline so it can be styled with `fill: currentColor`,
// mirroring the `unsafeSVG` directive used across the original Lit components.
interface RawSvgProps {
    svg: string;
    className?: string;
}

export function RawSvg({ svg, className }: RawSvgProps) {
    return <span className={className} dangerouslySetInnerHTML={{ __html: svg }} />;
}
