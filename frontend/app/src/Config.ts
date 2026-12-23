class Config {
    public static readonly API_URL = process.env.NEXT_PUBLIC_API_URL || 'https://bobik.lan:8080';
    public static readonly VIDEO_URLS = [process.env.NEXT_PUBLIC_VIDEO_URL || 'https://bobik.lan/video/'];
}

export default Config;