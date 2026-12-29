use std::{env, fs::File, io, path::PathBuf};
fn main() {
    println!("cargo:rerun-if-changed=azan.ico");
    println!("cargo:rerun-if-changed=../build/azan-connect.exe");
    tauri_winres::WindowsResource::new()
        .set_icon("azan.ico")
        .compile()
        .unwrap();
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("connect.gz");
    let mut packed =
        flate2::write::GzEncoder::new(File::create(out).unwrap(), flate2::Compression::best());
    io::copy(
        &mut File::open("../build/azan-connect.exe").unwrap(),
        &mut packed,
    )
    .unwrap();
    packed.finish().unwrap();
}
