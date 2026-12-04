module devnet_probe::probe;

use std::vector;

public fun count(values: &vector<u64>): u64 {
    vector::length(values)
}

#[test]
fun counts_elements() {
    assert!(count(&vector[10, 20]) == 2, 0);
}
