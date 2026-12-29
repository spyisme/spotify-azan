"""Presentation helpers for the Spotify Azan Windows app."""
from PySide6.QtCore import Qt, QPointF, QRectF
from PySide6.QtGui import QColor, QLinearGradient, QPainter, QPainterPath, QRadialGradient
from PySide6.QtWidgets import (QFrame, QHBoxLayout, QLabel, QPushButton, QVBoxLayout,
                               QWidget)

STYLE = """
QWidget { background: transparent; color: #f5faf8; font: 14px "Segoe UI"; }
QWidget#shell, QMenu, QMessageBox {background: #101d20;}
QLabel#title {font: 600 26px "Segoe UI"; }
QLabel#brand {font: 600 17px "Segoe UI";}
QLabel#sub {color: #b1c4c6;}
QLabel#eyebrow {color: #85e8c3; font: 600 12px "Segoe UI"; letter-spacing: 1px;}
QLabel#caption {color: #cadada; font: 600 13px "Segoe UI";}
QLabel#warning {color: #ffcd98; font-size: 13px;}
QLabel#code {font: 600 28px "Consolas"; color: #80edc1; letter-spacing: 3px;}
QLabel#prayer {font: 600 43px "Segoe UI";}
QLabel#clock {font: 300 57px "Segoe UI"; color: #92f1cb;}
QFrame#box {background: #192c30; border-radius: 12px;}
QFrame#rule {background: #2a4043;}
QPushButton {border: none; border-radius: 10px; padding: 10px 15px; background: #243b40; font-weight: 600;}
QPushButton:hover {background: #325056;}
QPushButton#choice {background:#192e32; border:1px solid #345055; border-radius:15px; padding:0;}
QPushButton#choice:hover, QPushButton#choice:focus {background:#20403d; border:1px solid #7ae6bc;}
QPushButton:focus {border: 1px solid #a6eedb; padding: 9px 14px;}
QPushButton#primary {background: #7ae6bc; color: #0b2621;}
QPushButton#primary:hover {background: #a0f6d5;}
QPushButton#quiet, QPushButton#danger {background: transparent; color: #c3d6d6;}
QPushButton#quiet:hover, QPushButton#danger:hover {background: #1d3237;}
QPushButton#danger {color: #ffb7a9;}
QPushButton#tab {padding: 7px 13px; background: transparent; color: #adc2c2; border-radius: 8px;}
QPushButton#tab:checked {background: #23443f; color: #89ecc6;}
QPushButton:disabled, QPushButton#primary:disabled {background: #253639; color: #779391;}
QLineEdit, QComboBox {border: 1px solid #365055; border-radius: 8px; padding: 8px 10px;
    background: #182a2e; selection-background-color: #317563; min-height: 20px;}
QLineEdit:focus, QComboBox:focus {border-color: #7ae6bc;}
QComboBox QAbstractItemView, QListView, QMenu {background: #1c3236; color: #fff; selection-background-color: #37655d;}
QMenu::item {padding: 8px 20px;}
QMenu::item:selected {background: #37655d;}
QToolTip {background:#203b39; color:white;}
"""


def label(text, style="", center=False):
    w = QLabel(text)
    w.setTextFormat(Qt.PlainText)
    w.setObjectName(style)
    w.setWordWrap(True)
    if center:
        w.setAlignment(Qt.AlignCenter)
    return w


def button(text, fn, style=""):
    w = QPushButton(text)
    w.setObjectName(style)
    w.setCursor(Qt.PointingHandCursor)
    w.clicked.connect(lambda: fn())
    return w


def row(*widgets):
    layout = QHBoxLayout()
    layout.setSpacing(9)
    for item in widgets:
        if item is None:
            layout.addStretch()
        else:
            layout.addWidget(item)
    return layout


def column(widget, margin=0, gap=12):
    layout = QVBoxLayout(widget)
    layout.setContentsMargins(margin, margin, margin, margin)
    layout.setSpacing(gap)
    return layout


def rule():
    w = QFrame()
    w.setObjectName("rule")
    w.setFixedHeight(1)
    return w


class Horizon(QWidget):
    """A quiet, scalable night skyline for the countdown."""
    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.scale(self.width() / 480, self.height() / 360)
        sky = QLinearGradient(0, 0, 0, 360)
        for y, color in [(0, '#142c34'), (.62, '#204747'), (1, '#518879')]:
            sky.setColorAt(y, QColor(color))
        p.setPen(Qt.NoPen)
        p.setBrush(sky)
        p.drawRoundedRect(QRectF(0, 0, 480, 360), 19, 19)
        clip = QPainterPath()
        clip.addRoundedRect(QRectF(0, 0, 480, 360), 19, 19)
        p.setClipPath(clip)
        glow = QRadialGradient(71, 65, 60)
        glow.setColorAt(0, QColor(255, 231, 165, 40))
        glow.setColorAt(1, QColor(255, 231, 165, 0))
        p.fillRect(0, 0, 140, 140, glow)
        moon, cut = QPainterPath(), QPainterPath()
        moon.addEllipse(QPointF(64, 60), 18, 18)
        cut.addEllipse(QPointF(71, 53), 17, 17)
        p.fillPath(moon.subtracted(cut), QColor("#ffe6af"))
        p.setBrush(QColor("#a5cec4"))
        for x, y, r in [(108, 81, 1), (77, 105, 1.5), (398, 55, 1.6), (437, 86, 1),
                        (135, 31, 1), (362, 86, 1), (449, 153, 1.4), (34, 164, 1)]:
            p.drawEllipse(QPointF(x, y), r, r)
        for start, mid, end, color in [(258, 337, 270, '#2b5956'), (295, 322, 292, '#224945'),
                                       (328, 301, 337, '#183636')]:
            hills = QPainterPath(QPointF(0, start))
            hills.cubicTo(190, mid+45, 285, mid-40, 480, end)
            hills.lineTo(480, 360)
            hills.lineTo(0, 360)
            p.fillPath(hills, QColor(color))
        p.setBrush(QColor("#132d30"))
        for x, h in [(54, 241), (148, 264)]:
            p.drawRect(x-4, h+18, 8, 106)
            p.drawRoundedRect(x-7, h+27, 14, 4, 2, 2)
            tip = QPainterPath(QPointF(x-5, h+18))
            tip.lineTo(x, h)
            tip.lineTo(x+5, h+18)
            p.drawPath(tip)
        p.drawRect(54, 308, 99, 52)
        dome = QPainterPath(QPointF(69, 309))
        dome.cubicTo(57, 283, 96, 278, 101, 263)
        dome.cubicTo(106, 278, 145, 283, 133, 309)
        p.drawPath(dome)
        p.setBrush(QColor('#f4d9a1'))
        for x in (76, 99, 122):
            p.drawRoundedRect(x, 316, 5, 10, 2.5, 2.5)
        p.end()
