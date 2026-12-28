import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const hashFile = data => createHash('sha256').update(data).digest('hex');
export const installed = 'E:/Apps/OpenTV/resources/app-server';
export const previousServer = '451f2b9a64fcacedf1eccf7ab2da71fb82a701eb61da4a441af76d8421a60174';
export const previousModules = {
  'chunks/chunk-LER5K2ER.mjs': '9fec48dfa8e05134a5aacfdcbdf87cecc80b321a6e236752ff9a63a8d2768975',
  'chunks/chunk-WMKEGLMM.mjs': '2ec575250a8cf06fe74cea8648c9ddae8f392753331089bfc7937d772274f20d',
  'web/dist/assets/media-refs-aNk89gor.js': 'cef07bc5eb61d60454fc32bd515b47971674c1ed992440b7102683d6b7905479',
};
export const labRevision = '3edabeaa47cd04b3de33ad75fee0efab7a6fe48f';
export const integrationBase = 'b59c23ca545386418988230bccf75ca9c42a535d';
export const ref2vaRevision = '9bfd50a53898c616e8f1232d90b05f04f0c0e9ce';
export const bindingRevision = '8b2891b9a9ed31d78c5cad0336853aee6b8326bd';
export const directorRevision = '334e9517d2cdb47cbe6e7b88ba731cdcc170b7a9';
export const centerRevision = '6e010674357914a20e01ca3790a49cd627c178ff';
export const tagsRevision = 'f04789ed4f42c6cf2ab85458e0a7e9c2a3afbff6';
export const modeRevision = '47ddc286fce88a4697d114d03d797e5a380a7335';
export const dockRevision = '30e006173d3616621e21855174779ef64fc64f1b';
export const targetTree = '5c4f15a8c9e45e991c02e5dec737e26b47c5008f0845655a876c410c965a36af';
export const originalFiles = '824930cffee257eafee7f428353f7e8aa62c9de8fddcb2b186c7ad8f910ef654';
export const recoveryServer = '01295e191d3a7130214a5b31b1676bc7f1373c63d92a3180b4b723847a863fd0';
export const timedServer = 'd7c279b4174250bf3d7877ae3ef0826994809513c44f1cba73cd546542173f4c';
export const freeformServer = '2bae770cc14ba38ab1570b7a05c88f7334c5c38321cf0758cbf8450f43478cfe';
export const freeformWeb = '65e829d767320b6c4718365f1c0e7a163adfd28af345605c9c908e7811165606';
export const independentServer = '6ca70caaa338d918be40ec76454da369ea271ffa74e41bcb2de993c423a035e9';
export const draftServer = '5dcc32ec84613b7a5689565f52a65616c61f4c77421cfd997241b89395596c2c';
export const productionServer = 'd2ea73fa2ceb65c547fc78561bed33beabf5e04b02d53031955221d6dc0350ed';
export const modeServer = 'f9ead31cc4acc9e5d6373cd6c71faa00c2c6c7487ef99d00c4ddeea05958d398';
export const dockServer = '1c3509e76e94cd902712f4d8d407e687ffc77a6a0284513e6a167f91e462c2f8';
export const historyServer = 'c9aec1ecbc6acf2ea3caaad10ce0b654554dd568f668af1545525bb55da54463';
export const recoveryWeb = '3a101a830c574ad118591512f23181691df4f22e26cb4c9cfd0e910506732aeb';
export const timedWeb = 'def67f7d8e9f8801021e06b4433df139734b288dcf7e942cac9b2b07d43aa702';
export const independentWeb = '7a8315aaecb91863e0588d5216151c053d9951db1c1b997b8b0ca2652de2ccb1';
export const draftWeb = '050133e5cdd1a6dd5356b4f2655dcbc9d5790517c154f765e348aa03529f94f8';
export const flLoraWeb = '2a28d8ef350efbdcd699682d429ca95c4e2de8bc23cb6a8066461f75ec4aea8e';
export const productionWeb = '3634d5c58e4d7ce44a8e7409ae67161284196739e66876e480edea96ac6b9c9f';
export const modeWeb = '922f8c664ee6d2783a35fcdf7798b8e71ac91cdc434cdd336b2d10609892d42e';
export const dockWeb = 'b239a855a9be0d78c2ccf11e63eac0b40f4e7505a1eff0ea76a6fa2d5cf3eec8';
export const historyWeb = '8a48ef1350bfddeefc901f33d32a5010521cd610f155338837c203cc812272eb';
export const storyboardServer = '7f3ffd1e5618505baf06620fe6c3272081cd67ae300bea0081b9fbbf9609d73a';
export const storyboardWeb = '3d0b830624dfe690fd52b1bc0b0fe1c629faf878421d5d2aa7b133bbfe1cf476';
export const openingServer = '1e9759f873da1d1bd3d65fd9109ec6e77d962b04cb1d92abac41ccbef408500e';
export const openingWeb = '036493ebe8bb2344e90351354dc2dc4d75795d9575e2b33f93028b1dda620366';
export const labServer = '5c3487e6127733f61259a3a553a370324b1bd1ba110a7eeba347906fc3fb7f9d';
export const labWeb = 'c6090490306b50c7dc3a22980ceb4da04aa3dc189ee3b66623c07a047510111f';
export const h3Server = '68f95488cfbd400e87ccd7870886914cd57f88c0addc3ce734627f4d18ef7bef';
export const h3Web = '24425c6fdf3a94ea8fdf397e8a795e78e1cb99a546b5e711c605c0178131e9a9';
export const storyboardModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-BX6mP_X6.js': '1cb4b7914b3e629983703b9645ea7b0885a7361d60d24846c5f169e0f3815123'
};
export const recoveryModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-BW5WUMMT.js': '6656d2e6ec7a98cd8bbfee71fc95322c744ba6824bff9e0aed8bc4e7f67301f5'
};
export const timedModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-DWvQvDFR.js': '23d61f046d0b828c3ab943c79237b77009e03320d71ff2cb6985a4181aa510da'
};
export const freeformModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-Lriz8CQ3.js': '3b23ac3d6a1e1a0e18ba1bf43612cc680b6d4acaced29ef9f06693d48f32d70c'
};
export const independentModules = {
  'chunks/chunk-HIQG6RZQ.mjs': '0ae581d6f3e25e0430354bf6a07e96106e17cc5e531042c95ee0ccf14546c877',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-Buvl1s-e.js': 'd3718222f7c0c5c26806aeb476e759fd9e8f39d97afc081cfde9cc023bb7fa1e'
};
export const loraServer = 'ec1830cf3b83771b561bb84706213c5e6bac137f37227c39f30ea9a3137c1e93';
export const loraWeb = '06652e426fdbcb66fb21f16798516aa8371d8aebc9f7a59913d0db8f0f781165';
export const loraModules = {
  'chunks/chunk-HIQG6RZQ.mjs': '0ae581d6f3e25e0430354bf6a07e96106e17cc5e531042c95ee0ccf14546c877',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-DdXjh802.js': 'a3aaae9887e03769cbd1aac6d01db1772cf42a547a757ac54431afbbd192ba3b'
};
export const draftModules = {
  'chunks/chunk-HIQG6RZQ.mjs': '0ae581d6f3e25e0430354bf6a07e96106e17cc5e531042c95ee0ccf14546c877',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs--9GBI6WX.js': '0eb5d1f97893bb05c1c080bb7eb908a049d6a99be3803101c61c1f6009f78709'
};
export const flLoraModules = {
  'chunks/chunk-HIQG6RZQ.mjs': '0ae581d6f3e25e0430354bf6a07e96106e17cc5e531042c95ee0ccf14546c877',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-CyYGz2v5.js': '419922cdbe2da842cf7ce83824c7484c574dd212840784c43e9e28ef369065b4'
};
export const tagsServer = '0995a25711646a8c7c56edeb3a3663ec66d497a4c8c4b0c5b71fab48c335d2b0';
export const tagsWeb = '95983f957dbd5e185f7502558475d6490fe90003fc678681ddb5981896501aea';
export const tagsModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-DjC8fOBs.js': '07cba7d893a7a1778b823395e7b5c3220792cd08b78793f0036dced6cb18b930'
};
export const quickServer = '8473100c4170ef9fdc19a9621497b399f92534d2a70b5921f16b2e9bcdf186f1';
export const quickWeb = '1ca55d4beea9280f7fc6a10bdcecab0b22bb8cf999ea6b515d95e0d8eb04257c';
export const quickModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-C78JwfDn.js': '6336f77d3ddd954ddfe086b82416a0fec58300251486c5c9d24fe0a63163b1cf'
};
export const leadsServer = '21267be8629a970eeb347eb52e943674981e051f6f4b41a52d2baf53a5dee02a';
export const leadsWeb = '220453feb9a8ab529d19a8386944cb98e3de7337a3751e442f98c47823ef8b59';
export const leadsModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-C5LUOwaT.js': '0f2df5ade7bfd2e0bc0fe2ed0dffdef35dad97ef5124c4ed49cd2b311dc1edad'
};
export const previewServer = '24b4cd7bd146e135355fb3a53d27ed11c441e086065edca5416bc3ddc8bdb31e';
export const previewWeb = '0624c759898f08738181b700b23e05af8f9261ff61b5ab8889a9cb6fbab01d01';
export const previewModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-C663lpJ2.js': 'e63aa1ee5debdb3034f42aa86775a04bade8de350d79ad75d261711122f24236'
};
export const pickerServer = 'f1734de89eaba272d524c835d2e40de80faa3b62c8dee6a83e3985f1977d339e';
export const pickerWeb = '1ed9352723b7d3da632b31928a61c17b11aaf4b45497106da1756615c4a67f53';
export const pickerModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-ZleWMyKL.js': 'e0cf9764082ea6314706c9e010200e93e2a14114b89adaab33e2943bba7df040'
};
export const authServer = '0e6832e7846e4d9c209e99463c9c56cceb213a344737fceba9195d841a117ece';
export const authWeb = 'ca22946cec10fa9d7a496777d9eb087abfe4442f2677e068e77e48b4c2cfe815';
export const authModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-CHgIQaU_.js': 'eebe2e9025f2e7fc34182c9aaa29eb50c8c8fa47b0d34ff96ec9f22642e447fd'
};
export const recheckServer = '34d49a3b9de9c9f126badd2570c3054eb903dff1111301739bb0e1dce11b95e8';
export const recheckWeb = 'd69bad4e27273159d4ad318badfb640c04a8924a4d6600778032c8fb81120445';
export const recheckModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-DY3z0VBQ.js': 'a6deb5e62eed772173fa4891290d77bb607a6e37bfbc781b134bce5b7030dac0'
};
export const diagnosticsServer = '94dacf698dd40bf575e614eacd416d7eb20c83bd60a0b66113bb461515720170';
export const diagnosticsWeb = '4d43f98f49be4387a14cfdf3a07f4dbeecdfbef7d6a3769ae51c91e1b04aec80';
export const diagnosticsModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-C3ih0Ipb.js': '104531d4d77547c8d1fa195120811cd735566f334edbd15a892eecc0ba106ef8'
};
export const envelopeServer = '15ce2377d95ba7284f1b77eddbc21d782a96a18544dd325513ae5214d3dcae16';
export const envelopeWeb = '76f8f934b395cb2beb00df6458245a22bcf1c0b067740480d0085586556d35ef';
export const envelopeModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-fCebIH6P.js': 'e58c2cdcd8a51483b63414f32a09e1863178e2121d6b91b2b889858f02c61255'
};
export const detailServer = 'cc31141fa1b118981a95187dc0a4b497e74fb7843c6384616d96b8cfcad2baed';
export const detailWeb = '6f133e38432ff2258d7897a0ae3efa6940ef47183015e67b0cd1259dc4121241';
export const detailModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-DtdmFMPN.js': 'a4c9eaad0c57d9d32b3e63859e1ea96a7a16fbaee7118944654fb6ba2f877db7'
};
export const combinedServer = 'f554a74a613ee6058227c160fec8bea028635d53e36cfba02132ee8c54c4ca9a';
export const combinedWeb = 'a1c5f390cfa1ad40610e7a5fe4ed64e496782d96affa924384c5b8b66fcb0d23';
export const combinedModules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-ol2EWjq0.js': 'a84ac5f6bed9bc38f5130eef47f43d2215dc95712c58ad41774eb39711f5d5e8'
};
export const centerV1Server = '2987451557f80e025303958122579d86d7ff07e4039cb9277c7bdd3d927f0968';
export const centerV1Web = '27a572eb25db00c515b43ae2840a258189329fc0c85b792a1ec8a57ab0c8c190';
export const centerV1Modules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-_6e9d9we.js': 'f6162845185758be9d5cd2eed5d4f2a686a75cb3c48b0379070e9e32be0e964b'
};
export const centerV2Server = '334fde0c83bf34e8a2c90960115fb55cfa415f47edf867210661f9539d5fe6b0';
export const centerV2Web = 'cbe9a7fb4969e9f2a1141035ac6cc1e03e6b14d4acf3c943c88c80f299b7aaf5';
export const centerV2Modules = {
  'chunks/chunk-F3LPDRN7.mjs': '239febc9e0e426cb7075b6e96f16537b089cecf68a1fd5df2107e761d5112744',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/media-refs-CHi_ZyqG.js': '19c74633b2fdc983549d381a864489c212a274725473f16f72fcec956837c3d0'
};
export const centerV3Server = 'ab7c15a79325ffc0dd3f68c42b3ff014bec3313f1fda8d73713fb1f4d6e554ae';
export const centerV3Web = '0b83e68af3a541913b1cca34dcc20c7149700f9cbbfbd0afeda0bd2e6d690342';
export const centerV3Modules = {
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'chunks/chunk-T6QLHSRT.mjs': 'a73c89fd9bbfb847990eedc7a71d1ec201831c4f1de83c21ef15f87f5c99e1c6',
  'web/dist/assets/storyboard-plan-DAds4iwX.js': '432406e1f40f3bb8a23e5b75784e9bb375754af45cb23b018e01905d9eb067dd'
};
export const bindingServer = 'b0c15ef0e6f412e3536e822736a7602cd829a9d01e7c65e5ce09dec2a4314e13';
export const bindingWeb = '8fb4d81239c21789a2d015e3eddf8e71032ae20f96aa11840281b215e056aa14';
export const bindingModules = {
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'chunks/chunk-T6QLHSRT.mjs': 'a73c89fd9bbfb847990eedc7a71d1ec201831c4f1de83c21ef15f87f5c99e1c6',
  'web/dist/assets/storyboard-plan-28Dcd77r.js': '0f4df5c98bf5ea3ed954ed98fdfe7686fd9fd9e81cc8ac974040781937e5782b'
};
export const ref2vaServer = '6e6893dc39ac1557ab7aa3be20234f21ffd0c3d8acc8c5c74c1cbfa16ce95d5d';
export const ref2vaWeb = 'e48d53e5f9b4cf292ea809cb83423638086731e554fd4e6e93647de5b380c3c0';
export const ref2vaModules = {
  'chunks/chunk-RZB5WOL7.mjs': '7e555ad6e591bb07d56954802c7fbf1388410a56f5ac84e0ce4380970093f252',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/storyboard-plan-BjJbhxNW.js': 'cd7803eaad080d5d2725456c196afcd33f7ea4f05e5b9d2c5540042924d2dd6d'
};
export const promptModules = {
  'chunks/chunk-KYEPXWWR.mjs': 'cd71c8b336a782321b1d6b297fb0c17f7ffc10eb1edf3d1d41c975176201e2d6',
  'chunks/chunk-T33KJBYI.mjs': 'e706a1c5f73f67356624d3fd2321165749c6229017097e7c42d751000f4c9d04',
  'web/dist/assets/storyboard-plan-CTjzJ6Pg.js': '2e598fdfd3075f5a89b10f871df059c15a4c57ca6a660f913b033819cec0d3c1'
};
export const modeModules = {
  'chunks/chunk-272ESWQU.mjs': '0e724592cf2df715e782e67fb4767be83ce4c3da0a44f8940acb5452516c4631',
  'chunks/chunk-C7ZIPQNA.mjs': 'bd03ea0bfa5c163258eb2b16425548142967faa5d7a1cac027d79f96eee733fb',
  'web/dist/assets/media-refs-Ip2jsh5S.js': 'e16c6bd43ca03515030ab89ba9de6e3bb983210eb9db5f1d9b162559e6c120cd'
};
export const dockModules = {
  'chunks/chunk-HIQG6RZQ.mjs': '0ae581d6f3e25e0430354bf6a07e96106e17cc5e531042c95ee0ccf14546c877',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-B6v5gI2h.js': '34e64d53a85964c1ccdb688386d7d613fb1f3a0d5329a734cab808d88aa4b6d0'
};
export const historyModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-DJQaYH4q.js': '0c6204264b734079ec9793971d428ea506c99f32cf7070fe7d61de925ad2b66f'
};
export const openingModules = {
  'chunks/chunk-K6RVSNCE.mjs': '69fa5373584e8d00e64682cd510662251b4b08a8e371b68ac3ffd03a9bc28ff7',
  'chunks/chunk-V4VFP547.mjs': '0e86cdec3bacf69c65dc26bc99b3edb3d7ba5ceb5b67ea5d3f7f6c3a1c91afde',
  'web/dist/assets/media-refs-6TmFKxT8.js': '391dad252534c7014a5e6992d4ecc33f66f24d24f51462ca9d61e78a5b6835fe'
};
export const labModules = {
  'chunks/chunk-OF6MXU4F.mjs': '80c045412797a06f11199d645b65b12fae227ad8f48abd8ddf7fd172628e2014',
  'chunks/chunk-VTBQX6LP.mjs': '4846c16f3d6b56a6f715435b18ab714dfa740ee82a9631aa16de4d2049fa733c',
  'web/dist/assets/media-refs-CFwGM3i-.js': '750b2a02b4ef99708edbea3672bbd654141d6b7ba64138930bb51acadd15378a'
};
const paths = dir => readdirSync(dir, { recursive: true }).map(f => f.replaceAll('\\', '/'))
  .filter(f => statSync(join(dir, f)).isFile()).sort();
const slot = /"OPENTV_(sensitiveGuidance|sensitiveFraming)_(?:[^"\\]|\\.)*"/g;

function stamp(source, prompts = []) {
  return source.replace(slot, (literal, name) => {
    JSON.parse(literal);
    const prompt = prompts.find(p => p.name === name);
    return JSON.stringify('OPENTV_' + name + '_' + (prompt ? JSON.parse(prompt.output) : ''));
  });
}

export function fingerprints(dir) {
  const modules = {};
  const entries = paths(dir).map(file => {
    const bytes = readFileSync(join(dir, file));
    if (bytes.includes('OPENTV_sensitive')) modules[file] = hashFile(stamp(bytes.toString()));
    return [file, modules[file] ?? hashFile(bytes)];
  });
  return { modules, tree: hashFile(JSON.stringify(entries)) };
}

export function promptChanges(dir, prompts, modules) {
  return Object.entries(modules).map(([file, hash]) => {
    const before = readFileSync(join(dir, file), 'utf8');
    if (hashFile(stamp(before)) !== hash) throw Error('Unrecognized production module ' + file);
    const after = stamp(before, prompts);
    if (hashFile(stamp(after)) !== hash) throw Error('Invalid prompt replacement');
    return { file: 'app-server/' + file, before, after };
  });
}

export function inventory(dir, files) {
  return files.map(file => {
    const path = join(dir, file);
    return [file, existsSync(path) ? hashFile(readFileSync(path)) : null];
  });
}

export function deploymentFiles(stage) {
  const files = paths(stage);
  const last = ['startup-files.json', 'web/dist/index.html', 'server/index.mjs'];
  return [...files.filter(f => !last.includes(f)), ...last];
}
