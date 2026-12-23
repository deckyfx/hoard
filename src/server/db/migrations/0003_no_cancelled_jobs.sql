-- There is no cancelled state any more: Remove takes a job off the list instead. Cancelled
-- jobs held no files (their partial files were deleted when they were cancelled).
DELETE FROM `jobs` WHERE `state` = 'cancelled';
