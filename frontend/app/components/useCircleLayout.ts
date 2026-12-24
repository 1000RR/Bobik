import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

//Lays out alarms and toggles so that all gaps in a row are the same, including those at the edges and the one with the
//line between the two. If one row isn't enough, the toggles stack in a column of their own, with a full gap on both
//sides of the line, so that they are centered between the line and the edge
export function useCircleLayout(alarmCount: number, toggleCount: number, minGap: number) {
    const rowRef = useRef<HTMLDivElement>(null);
    const circleRef = useRef<HTMLDivElement>(null); //around any circle whose text always fits
    const [{ width, size }, setMeasured] = useState({ width: 0, size: 0 });

    const measure = useCallback(() => {
        if (!rowRef.current || !circleRef.current)
            return;
        const width = rowRef.current.getBoundingClientRect().width;
        const size = circleRef.current.getBoundingClientRect().height; //the width is set from this
        setMeasured((last) => last.width === width && last.size === size ? last : { width, size });
    }, []);

    useLayoutEffect(measure); //after every render, as half height changes the size

    useEffect(() => {
        const observer = new ResizeObserver(measure);
        [rowRef.current, circleRef.current].forEach((element) => element && observer.observe(element));
        return () => observer.disconnect();
    }, [measure]);

    const fitting = size ? Math.max(2, Math.floor((width - minGap) / (size + minGap))) : Infinity;
    const isOneRow = alarmCount + toggleCount <= fitting;
    const toggleColumns = isOneRow ? toggleCount : 1;
    const alarmColumns = Math.max(1, isOneRow ? alarmCount : Math.min(alarmCount, fitting - 1)); //without alarms their place stays empty
    const columns = alarmColumns + toggleColumns;
    const gapsAtLine = isOneRow ? 1 : 2;
    const gap = Math.max(0, (width - columns * size) / (columns + gapsAtLine));
    const gapToLine = gap * gapsAtLine / 2;

    const getStyle = (count: number, paddingLeft: number, paddingRight: number) => ({
        gridTemplateColumns: `repeat(${count}, ${size ? `${size}px` : "1fr"})`,
        columnGap: gap,
        paddingLeft,
        paddingRight
    });

    return {
        rowRef,
        circleRef,
        alarmsStyle: getStyle(alarmColumns, gap, gapToLine),
        togglesStyle: getStyle(toggleColumns, gapToLine, gap)
    };
}
