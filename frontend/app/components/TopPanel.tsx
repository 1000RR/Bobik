"use client";
import { useRef } from "react";
import { useScrollThreshold } from "@components/useScrollThreshold";
import AlarmEnableButton from "@components/AlarmEnableButton"
import Panel from "@components/Panel"
import { toggleAllPanels } from "@components/useCompactPanels";

const tapTimesThreshold = 3;
const tapThresholdMsec = 400; //longest pause between two taps

const TopPanel: React.FC = ({}) => {
    const shrink = useScrollThreshold(10); 
    const tapCount = useRef(0);
    const lastTapTime = useRef(-Infinity);

    //Triple tapping toggles all of the indicator panels between full and half height
    const clickHandler = function(e: React.MouseEvent<HTMLDivElement>) {
        tapCount.current = e.timeStamp - lastTapTime.current > tapThresholdMsec ? 1 : tapCount.current + 1;
        lastTapTime.current = e.timeStamp;
        if (tapCount.current === tapTimesThreshold) {
            tapCount.current = 0;
            toggleAllPanels();
        }
    };

    return (
        <Panel 
            padding={shrink ? "0px" : "10px"}
            alignItems={shrink ? "flex-start" : undefined}
            position={"fixed"}
            zIndex={10}
            hidebackground={!!shrink}
            minHeight={"50px"}
            onClick={clickHandler}
            className={`topPanel ${shrink ? "shrink" : ""}`}
        >
            <AlarmEnableButton showIcon={!shrink} className={`alarmButton ${shrink ? "shrink" : ""}`}></AlarmEnableButton>
        </Panel>
    );
};

export default TopPanel;