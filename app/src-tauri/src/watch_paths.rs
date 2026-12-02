//! 文件监听报来的路径换成相对于项目文件夹的写法（用 / 分隔），网页按它判断是不是脚本变了。
//! 只用标准库，不碰 Tauri，单独编译就能测（见文件末尾的测试）。

use std::path::{Path, PathBuf};

/// 换成和项目文件夹一样的写法（canonicalize：Windows 上带 \\?\ 前缀，.. 解开）。
/// 删掉的文件 canonicalize 不了：往上找到还在的那一级文件夹，canonicalize 它，再把下面几级的名字接回去；
/// 一级都找不到时原样返回。
fn canonical_or_existing_parent(path: &Path) -> PathBuf {
    if let Ok(found) = path.canonicalize() {
        return found;
    }
    let mut names = Vec::new();
    let mut cur = path;
    while let (Some(name), Some(parent)) = (cur.file_name(), cur.parent()) {
        names.push(name.to_os_string());
        if let Ok(mut found) = parent.canonicalize() {
            for name in names.iter().rev() {
                found.push(name);
            }
            return found;
        }
        cur = parent;
    }
    path.to_path_buf()
}

/// 事件里的一个路径是项目文件夹（root，已经 canonicalize 过）里的哪个文件，用 / 分隔；不在项目文件夹里时返回 None。
/// 删掉的文件也要报出来：删了一个被别的控件引用的脚本，设计窗口要换一个干净的运行环境。
pub fn relative_to_root(root: &Path, path: &Path) -> Option<String> {
    let path = canonical_or_existing_parent(path);
    path.strip_prefix(root).ok().map(|rel| rel.to_string_lossy().replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::relative_to_root;
    use std::fs;
    use std::path::PathBuf;

    /// 临时目录里的一个项目文件夹，里面有 lib/
    fn temp_project(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vf-watch-paths-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("lib")).unwrap();
        dir
    }

    #[test]
    fn existing_file() {
        let dir = temp_project("existing");
        fs::write(dir.join("lib").join("wave.js"), "x").unwrap();
        let root = dir.canonicalize().unwrap();
        assert_eq!(relative_to_root(&root, &dir.join("lib").join("wave.js")).as_deref(), Some("lib/wave.js"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deleted_file_and_folder() {
        let dir = temp_project("deleted");
        fs::write(dir.join("lib").join("wave.js"), "x").unwrap();
        let root = dir.canonicalize().unwrap();
        fs::remove_file(dir.join("lib").join("wave.js")).unwrap();
        // 删掉的文件：靠还在的上一级文件夹换算
        assert_eq!(relative_to_root(&root, &dir.join("lib").join("wave.js")).as_deref(), Some("lib/wave.js"));
        // 连文件夹一起删了
        assert_eq!(relative_to_root(&root, &dir.join("gone").join("deep").join("a.js")).as_deref(), Some("gone/deep/a.js"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn watched_path_with_dot_dot() {
        // 开发时项目文件夹写成 CARGO_MANIFEST_DIR/../../project，监听报来的路径里带着 ..
        let dir = temp_project("dotdot");
        let root = dir.canonicalize().unwrap();
        let raw = dir.join("lib").join("..").join("lib").join("gone.js");
        assert_eq!(relative_to_root(&root, &raw).as_deref(), Some("lib/gone.js"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn outside_root() {
        let dir = temp_project("outside");
        let root = dir.join("lib").canonicalize().unwrap();
        assert_eq!(relative_to_root(&root, &dir.join("other.js")), None);
        assert_eq!(relative_to_root(&root, &dir.join("missing").join("other.js")), None);
        let _ = fs::remove_dir_all(&dir);
    }
}
