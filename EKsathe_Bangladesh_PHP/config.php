<?php
session_start();
$host='localhost'; $db='eksathe_bangladesh_v2'; $user='root'; $pass='';
try { $pdo=new PDO("mysql:host=$host;dbname=$db;charset=utf8mb4",$user,$pass,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC]); }
catch(PDOException $e){ http_response_code(500); die('<h2>Database connection failed</h2><p>Import database.sql in phpMyAdmin and check config.php.</p><pre>'.htmlspecialchars($e->getMessage()).'</pre>'); }
function e($v){return htmlspecialchars((string)$v,ENT_QUOTES,'UTF-8');}
function go($url){header('Location: '.$url);exit;}
function logged(){return !empty($_SESSION['user']);}
function flash($m){$_SESSION['flash']=$m;}
function notice(){if(!empty($_SESSION['flash'])){$m=$_SESSION['flash'];unset($_SESSION['flash']);echo '<div class="notice">'.e($m).'</div>';}}
