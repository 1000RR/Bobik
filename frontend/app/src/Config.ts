class Config {
    // Empty: the address that the page was opened from, where nginx passes /socket.io/ on to the controller
    public static readonly API_URL = process.env.NEXT_PUBLIC_API_URL || '';
    public static readonly VIDEO_URLS = [process.env.NEXT_PUBLIC_VIDEO_URL || '/video/'];
}

export default Config;