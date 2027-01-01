# 评审记录

保留评审意见、裁决、复验报告和专门归档的取证材料。临时差异文件、运行日志和标准错误由评审脚本按原路径在本机生成，Git 默认忽略。历史记录里的相对路径均以当时的工作树为准。

2027-01-01 清理前的 [完整目录](https://github.com/nehcuh/cmspark/tree/a6ef4d30784df41c171ecb5c4f045588dbda06ed/docs/audit/reviews) 保留了 199 份评审补丁、1 份差异文件、69 份日志和 7 份标准错误。要取回一份原件，可以执行下面的命令，按需替换文件名。

```sh
git show a6ef4d30784df41c171ecb5c4f045588dbda06ed:docs/audit/reviews/s46-main-pull-diff-20260806.patch > /tmp/s46.patch
```

#502 的五份任务回执归入 [502-punchlist-20260919](502-punchlist-20260919/)。一次性任务提示、调试脚本和早期 AppleScript 桥接原型可从同一提交取回。仍有消费者的回放脚本在 [scripts/w1e-replay.ts](../../../scripts/w1e-replay.ts)。
