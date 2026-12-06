//! WASM does not register node-only Antithesis reachability events.

use crate::ProtocolConfig;

pub fn register_reachability_for_config(_config: &ProtocolConfig) {}

#[macro_export]
macro_rules! assert_reachable_gated {
    ($message:literal, $expected_reachable:expr) => {{
        let _: fn(&$crate::ProtocolConfig) -> bool = $expected_reachable;
    }};
}
