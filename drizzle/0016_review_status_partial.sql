UPDATE review_records
SET status = 'partial'
WHERE status = 'success'
  AND error_message LIKE '部分文件审核失败：%';