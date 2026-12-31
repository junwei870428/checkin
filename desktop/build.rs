fn main() {
    // include_dir 不會發現新增的檔案，資料夾有變就重新編譯
    println!("cargo:rerun-if-changed=../migrations");
}
