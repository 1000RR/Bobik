/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable no-unused-vars */
"use client";
import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import styled, {css} from "styled-components";

const drawerDisplay = 'flex';
const PRESS_END_DELAY_MS = 300; //the click arrives shortly after the press ends

const readRememberedOpen = (key: string): boolean | null => {
	try {
		const value = window.localStorage.getItem(`drawer-open:${key}`);
		return value === null ? null : value === 'true';
	} catch {
		return null; //storage is blocked
	}
};

const rememberOpen = (key: string, isOpen: boolean) => {
	try {
		window.localStorage.setItem(`drawer-open:${key}`, String(isOpen));
	} catch {} //storage is blocked
};

const ButtonSizeStyle = css`
	width: calc(100% - 20px);
	height: 65px;

	@media only screen and (min-device-width: 320px) and (max-device-width: 430px) and (-webkit-device-pixel-ratio: 2), 
	   only screen and (min-device-width: 375px) and (max-device-width: 812px) and (-webkit-device-pixel-ratio: 3)
	{
	   font-size: 1.5em;
	}
`;

const ButtonTextStyle = css`
	text-align: left;
	font-size: 23px;
	font-weight: normal;
	font-family: "futura";
`;

const ButtonBorderStyle = css`
	border: 1px;
	border-style: solid;
	border-radius: 5px;
	margin: 10px 10px 0px 10px;
`;

const ButtonLayoutStyle = css`
	display: flex;
	justify-content: center;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	flex-direction: row;
	padding: 10px;
`;

const CompositeStyledButton = styled.button.attrs({
  className: "noselect"
})`
  ${ButtonSizeStyle}
  ${ButtonBorderStyle}
  ${ButtonLayoutStyle}
  ${ButtonTextStyle}
`;

const DrawerSpacing = css`
	gap: 10px;
	padding: 10px;
`;

//for a drawer that holds other drawers: they bring all their own spacing except below the last one
const NoGapBelowLast = css`
	& > :last-child {
		margin-bottom: 0;
	}
`;

const NestedDrawersSpacing = css`
	padding-bottom: 10px;
	${NoGapBelowLast}
`;

const Drawer = styled.div<{
	$disableinternalspacing?: boolean
}>`
	width: calc(100% - 20px);
	background-color: rgba(55, 55, 55, .4);
	margin: 0px 10px 5px 10px;
	border-radius: 5px;
	display: ${drawerDisplay};
	position: relative;
	justify-content: space-around; 
	overflow-y: auto;
	overflow-x: hidden;
	height: auto;
	
	${({ $disableinternalspacing }) => $disableinternalspacing ? NestedDrawersSpacing : DrawerSpacing}
`;

const ShrinkContainingDiv = styled.div.withConfig({
  shouldForwardProp: (prop) => prop !== "iscollapsed",
})<{ iscollapsed: boolean, $holdsdrawers: boolean }>`
	display: flex;
	flex-direction: column;
	justify-content: center;
	align-items: center;
	height: ${({iscollapsed}) => iscollapsed ? '0px' : 'auto'};
	overflow: hidden;
	width: 100%;
	${({ $holdsdrawers }) => $holdsdrawers && NoGapBelowLast}
`;

const ButtonWithDrawer: React.FC<{
	flexDirection: ('row' | 'column'),
	className?: string,
	children?: React.ReactNode,
	buttonText?: string,
	justifyContent? : ('space-around' | 'space-between' | 'center' | 'flex-start' | 'flex-end'),
	onClick?: React.MouseEventHandler,
	containsScrollable?: boolean,
	disableinternalspacing?: boolean,
	isOpen?: boolean,
	keepChildrenInDomOnClose?: boolean,
	/** Render the children, still hidden, as soon as the closed drawer's button is pressed */
	startOnPress?: boolean,
	/** Keep the open/closed state in this browser under this name. isOpen is then only the first-time default */
	rememberAs?: string
}> = ({ flexDirection, className, children, buttonText, justifyContent, containsScrollable, disableinternalspacing = false, isOpen = false, keepChildrenInDomOnClose=false, startOnPress=false, rememberAs}) => {
	
	//a remembered drawer stays closed until its state is read, so that its children don't start and stop
	const [isCollapsed, setIsCollapsed] = useState(rememberAs ? true : !isOpen);
	const [isPressed, setIsPressed] = useState(false);
	const pressEndTimerRef = useRef<number | undefined>(undefined);

	useLayoutEffect(() => {
		if (rememberAs) {
			setIsCollapsed(!(readRememberedOpen(rememberAs) ?? isOpen));
		}
	}, [rememberAs, isOpen]);

	useEffect(() => () => window.clearTimeout(pressEndTimerRef.current), []);

	const handlePressStart = () => {
		window.clearTimeout(pressEndTimerRef.current);
		setIsPressed(isCollapsed);
	};
	const handlePressEnd = () => {
		window.clearTimeout(pressEndTimerRef.current);
		pressEndTimerRef.current = window.setTimeout(() => setIsPressed(false), PRESS_END_DELAY_MS);
	};
	const handlePressCancel = () => { //the press turned into a scroll
		window.clearTimeout(pressEndTimerRef.current);
		setIsPressed(false);
	};
	const pressHandlers = startOnPress ? {
		onPointerDown: handlePressStart,
		onPointerUp: handlePressEnd,
		onPointerLeave: handlePressEnd,
		onPointerCancel: handlePressCancel
	} : {};

	const handler:React.MouseEventHandler<HTMLButtonElement> = function(event) {
		event.currentTarget.blur();
		setIsPressed(false);
		setIsCollapsed(!isCollapsed);
		if (rememberAs) {
			rememberOpen(rememberAs, isCollapsed);
		}
	};

	return (
	<>
		<CompositeStyledButton className={`drawer-button ${className ? className : ''} ${isCollapsed ? '' : 'button-enabled'}`} onClick={handler} {...pressHandlers}>
			{buttonText}
		</CompositeStyledButton>
		<Drawer style={{flexDirection: flexDirection, display: isCollapsed ? 'none' : 'flex', justifyContent: justifyContent, maxHeight: containsScrollable ? 'calc(100vh - 150px)': '' }} $disableinternalspacing={disableinternalspacing}>
			{!keepChildrenInDomOnClose ? ((!isCollapsed || isPressed) && children) : (<ShrinkContainingDiv iscollapsed={isCollapsed} $holdsdrawers={disableinternalspacing}>{children}</ShrinkContainingDiv>)}
		</Drawer>
	</>
	);
};

export default ButtonWithDrawer;