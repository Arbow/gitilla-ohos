use std::{env, path::PathBuf, process::Command};

fn main() {
    let prefix = PathBuf::from(env::var_os("HOME").unwrap()).join(".harmonybrew");
    let object = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("transport.o");
    println!("cargo:rerun-if-changed=transport.c");
    assert!(
        Command::new("clang")
            .args(["-fPIC", "-O2", "-Wall", "-I"])
            .arg(prefix.join("include"))
            .args(["-c", "transport.c", "-o"])
            .arg(&object)
            .status()
            .unwrap()
            .success()
    );
    println!("cargo:rustc-link-arg={}", object.display());
    println!("cargo:rustc-link-search=native={}/lib", prefix.display());
    println!("cargo:rustc-link-arg=-Wl,-rpath,{}/lib", prefix.display());
    println!("cargo:rustc-link-lib=git2");
    println!(
        "cargo:rustc-env=GITILLA_CA={}/opt/ca-certificates/share/ca-certificates/cacert.pem",
        prefix.display()
    );
}
