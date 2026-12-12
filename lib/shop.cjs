// 能自己下单的功能：商品在爱发电上，付款后爱发电自动发兑换码，客户回控制台填上就解锁（lib/redeem.cjs）。
// 以后别的功能也上架了，在这里加一条就行：features 是这份商品的兑换码能开通的功能编号，里面有锁着（或快到期）的才显示购买入口。
// 没有专门商品的收费功能，购买入口跳到爱发电主页（SHOP_HOME）。
const SHOP_HOME = 'https://ifdian.net/a/luobo-console';
const SHOP = [
  { id: 'robot', name: '小萝卜直播机器人', features: ['robot'], url: 'https://afdian.com/item/3def8cdce68f11f1b7a152540025c377' },
  { id: 'play', name: '像素大富翁 + 你画我猜外网扫码', features: ['fuweng', 'public_scan'], url: 'https://ifdian.net/item/951084e0f56111f1af04525400c8052f' },
];
module.exports = { SHOP, SHOP_HOME };
