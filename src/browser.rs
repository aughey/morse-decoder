use wasm_bindgen::prelude::*;

#[wasm_bindgen(module = "/web/cw-audio.js")]
extern "C" {
    #[wasm_bindgen(js_name = configureDecoderAssets)]
    pub fn configure_decoder_assets(url: &str);
    #[wasm_bindgen(catch, js_name = mountDecoder)]
    pub async fn mount_decoder() -> Result<(), JsValue>;
    #[wasm_bindgen(js_name = initDecoder)]
    pub fn init_decoder(callback: &js_sys::Function);
    #[wasm_bindgen(js_name = clearDecoder)]
    pub fn clear_decoder();
    #[wasm_bindgen(catch, js_name = startAudio)]
    pub async fn start_audio(device: &str) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_name = stopAudio)]
    pub async fn stop_audio() -> Result<(), JsValue>;
    #[wasm_bindgen(js_name = stopDecoder)]
    pub fn stop_decoder();
}
