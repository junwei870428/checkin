fn main() -> std::io::Result<()> {
    // 只跑測試時不用先建置畫面，但 include_dir 需要資料夾存在
    std::fs::create_dir_all("../dist/desktop")?;
    // include_dir 不會發現新增的檔案，資料夾有變就重新編譯
    println!("cargo:rerun-if-changed=../migrations");
    println!("cargo:rerun-if-changed=../dist/desktop");
    Ok(())
}
